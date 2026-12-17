#!/usr/bin/env python3
"""Push the current committed source to independent destinations, without deployment."""
import argparse
import concurrent.futures
import os
import re
import signal
import subprocess
import sys


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


def push(label, target, branch, commit, timeout):
    env = os.environ.copy()
    env['GIT_TERMINAL_PROMPT'] = '0'
    env.setdefault('GIT_SSH_COMMAND', 'ssh -o BatchMode=yes -o ConnectTimeout=10')
    try:
        process = subprocess.Popen(['git', 'push', '--', target, commit + ':refs/heads/' + branch],
                                   env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   start_new_session=True)
        try:
            output, _ = process.communicate(timeout=timeout)
            code = process.returncode
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                output, _ = process.communicate(timeout=2)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
                try:
                    output, _ = process.communicate(timeout=2)
                except subprocess.TimeoutExpired as error:
                    output = error.output or b''
                    process.stdout.close()
                    process.wait(timeout=2)
            code = 124
        return label, code, output.decode(errors='replace')
    except subprocess.TimeoutExpired as error:
        # Cleanup must not escape the worker and suppress this destination's summary.
        output = error.output or locals().get('output', b'')
        if isinstance(output, bytes):
            output = output.decode(errors='replace')
        return label, 124, output
    except (OSError, ValueError) as error:
        return label, 127, type(error).__name__


STABLE_BRANCH = 'codex/gitlab-v0'


def gitlab_snapshot(commit, target):
    """Keep the private history on GitLab while mirroring exactly the stable tree."""
    # Never import the GitLab parent into a public ref. A stale tracking ref
    # simply fails the normal non-fast-forward check.
    ref = 'refs/remotes/' + target + '/main'
    if target not in git('remote').splitlines() or not git('for-each-ref', '--format=%(refname)', ref):
        return commit
    tip = git('rev-parse', ref)
    if subprocess.call(['git', 'merge-base', '--is-ancestor', tip, commit]) == 0:
        return commit
    parents = git('show', '-s', '--format=%P', tip).split()
    if (len(parents) != 2 or git('rev-parse', tip + '^{tree}') != git('rev-parse', parents[1] + '^{tree}')
            or subprocess.call(['git', 'merge-base', '--is-ancestor', parents[1], commit])):
        raise ValueError('GitLab main has independent changes. Reconcile before publishing.')
    if parents[1] == commit:
        return tip
    return git('commit-tree', git('rev-parse', commit + '^{tree}'), '-p', tip, '-p', commit,
               '-m', 'Mirror stable Atlas source ' + commit)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--gitlab', action='store_true',
                        help='Also publish the v0 maintenance branch to GitLab main.')
    args = parser.parse_args()
    try:
        os.chdir(git('rev-parse', '--show-toplevel'))
        if git('status', '--porcelain'):
            raise ValueError('Working tree must be clean before pushing.')
        commit = git('rev-parse', 'HEAD')
        expected = os.environ.get('EXPECTED_COMMIT', '')
        if expected and not re.fullmatch('[0-9a-f]{7,40}', expected):
            raise ValueError('EXPECTED_COMMIT must be a 7-40 character lowercase commit SHA.')
        if expected and not commit.startswith(expected):
            raise ValueError('Source commit mismatch; no push performed.')
        source = git('symbolic-ref', '--quiet', '--short', 'HEAD')
        version = git('show', commit + ':VERSION')
        if not re.fullmatch(r'v[01]\.\d+\.\d+', version):
            raise ValueError('Expected v0.x.x or v1.x.x in VERSION.')
        stable = version.startswith('v0.')
        if stable and source == 'main':
            raise ValueError('Publish from the GitHub v0 maintenance branch, not GitLab main.')
        release = source == 'main' or source == STABLE_BRANCH
        branch = os.environ.get('BRANCH') or (STABLE_BRANCH if stable and release else source)
        if branch in ('main', STABLE_BRANCH) and (
                not release or stable != (branch == STABLE_BRANCH) or
                (not stable and source != 'main')):
            raise ValueError('Source and destination release lines do not match.')
        if args.gitlab and not (stable and release and branch == STABLE_BRANCH):
            raise ValueError('--gitlab requires the v0 maintenance branch.')
        if subprocess.call(['git', 'check-ref-format', 'refs/heads/' + branch],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL):
            raise ValueError('BRANCH must be a valid destination branch.')
        if stable and git('ls-tree', '--name-only', commit, 'internal/prediction', 'internal/gpurisk'):
            raise ValueError('Stable releases cannot include prediction packages.')
        timeout = float(os.environ.get('GIT_PUSH_TIMEOUT_SECONDS', '60'))
        if not 0 < timeout <= 3600:
            raise ValueError('GIT_PUSH_TIMEOUT_SECONDS must be between 0 and 3600.')
        github = os.environ.get('GITHUB_PUSH_TARGET') or 'git@github.com:CraftsmanChain/Atlas.git'
        targets = [('GitHub', github, branch)]
        if args.gitlab:
            gitlab = os.environ.get('GITLAB_PUSH_TARGET') or 'origin'
            targets.append(('GitLab', gitlab, 'main'))
        commits = {'GitHub': commit}
        for label, target, _ in targets:
            urls = git('remote', 'get-url', '--push', '--all', target).splitlines() if target in git('remote').splitlines() else [target]
            if len(urls) != 1:
                raise ValueError('Multiple push URLs for ' + label)
            url = urls[0]
            if label == 'GitHub':
                if not (re.match(r'^(git@github\.com:|https://github\.com/|ssh://git@github\.com/)', url)
                        or os.path.isabs(url)):
                    raise ValueError('Expected a GitHub remote or local repository.')
            else:
                if 'github.com' in url or target == github:
                    raise ValueError('Expected a separate GitLab destination.')
                commits[label] = gitlab_snapshot(commit, target)
        print('Pushing ' + commit + ' to ' + ', '.join(
            label + '/' + destination for label, _, destination in targets), flush=True)
        failed = False
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(targets)) as pool:
            futures = [pool.submit(push, label, target, dest, commits[label], timeout)
                       for label, target, dest in targets]
            for future in concurrent.futures.as_completed(futures):
                label, code, output = future.result()
                print('[' + label + '] ' + ('SUCCESS' if code == 0 else 'FAILED') + ' exit=' + str(code))
                print(output.rstrip(), flush=True)
                failed |= code != 0
        return int(failed)
    except (ValueError, subprocess.CalledProcessError) as error:
        print(str(error) if isinstance(error, ValueError) else 'Git source preflight failed.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
