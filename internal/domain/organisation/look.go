package organisation

import (
	"regexp"
	"slices"
)

// Color is a token of the design system's palette (ADR-0121), never a CSS
// value: the UI decides what each looks like in each theme.
type Color string

// Colors.
const (
	ColorSlate  Color = "slate"
	ColorRed    Color = "red"
	ColorOrange Color = "orange"
	ColorAmber  Color = "amber"
	ColorLime   Color = "lime"
	ColorGreen  Color = "green"
	ColorTeal   Color = "teal"
	ColorCyan   Color = "cyan"
	ColorBlue   Color = "blue"
	ColorIndigo Color = "indigo"
	ColorViolet Color = "violet"
	ColorPink   Color = "pink"
)

// Colors returns the palette in display order.
func Colors() []Color {
	return []Color{ColorSlate, ColorRed, ColorOrange, ColorAmber, ColorLime, ColorGreen, ColorTeal, ColorCyan, ColorBlue, ColorIndigo, ColorViolet, ColorPink}
}

// Valid reports whether c is in the palette.
func (c Color) Valid() bool { return slices.Contains(Colors(), c) }

// LeastUsed returns the color the fewest definitions have; used counts them by
// color. Of several it is the first in display order, with slate last: a plain
// grey is the least useful one to tell definitions apart by.
func LeastUsed(used map[Color]int) Color {
	order := append(Colors()[1:], ColorSlate)
	best := order[0]
	for _, c := range order[1:] {
		if used[c] < used[best] {
			best = c
		}
	}
	return best
}

// MaxIcon is the longest icon name.
const MaxIcon = 100

var iconName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$`)

// ValidIcon reports whether name is an Iconify name (set:name). Ledger stores
// the name only, never the drawing.
func ValidIcon(name string) bool { return len(name) <= MaxIcon && iconName.MatchString(name) }

// HasLook reports whether definitions of kind k have a color and an icon.
func (k Kind) HasLook() bool { return k == KindCategory || k == KindLabel }
