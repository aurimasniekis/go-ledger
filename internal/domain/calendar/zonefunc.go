package calendar

import "context"

// ZoneFunc returns the reporting zone in force when it is called. The zone can
// change while the process runs (ADR-0066 point 6a): code that derives dates
// asks for it once per operation, through [ZoneFunc.In], and keeps that zone
// until the operation ends, so work in flight finishes with the zone it
// started with. A nil ZoneFunc returns the zero zone.
type ZoneFunc func() Zone

// FixedZone returns a ZoneFunc that always returns z.
func FixedZone(z Zone) ZoneFunc { return func() Zone { return z } }

type zoneKey struct{}

// WithZone returns a copy of ctx that pins z as the zone of the operation ctx
// carries, for example one API request. [ZoneFunc.In] prefers it, so every
// step of the operation uses the same zone even if the reporting zone changes
// meanwhile. The zero zone pins nothing.
func WithZone(ctx context.Context, z Zone) context.Context {
	if z.IsZero() {
		return ctx
	}
	return context.WithValue(ctx, zoneKey{}, z)
}

// ZoneFrom returns the zone pinned in ctx by [WithZone].
func ZoneFrom(ctx context.Context) (Zone, bool) {
	z, ok := ctx.Value(zoneKey{}).(Zone)
	return z, ok && !z.IsZero()
}

// In returns the zone pinned in ctx, else the zone f returns now (the zero
// zone when f is nil).
func (f ZoneFunc) In(ctx context.Context) Zone {
	if z, ok := ZoneFrom(ctx); ok {
		return z
	}
	if f == nil {
		return Zone{}
	}
	return f()
}
