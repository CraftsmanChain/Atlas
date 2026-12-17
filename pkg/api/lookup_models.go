package api

import "time"

type LookupBatchGrant struct {
	IP        string    `gorm:"primaryKey"`
	ExpiresAt time.Time `gorm:"not null"`
}
