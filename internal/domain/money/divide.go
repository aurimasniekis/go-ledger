package money

import "math/big"

// DivRound returns d / n rounded to scale digits after the point, ties to the
// even digit. It is for figures that are only shown, such as an average; a
// sum or a stored amount is never divided. It panics when n is not positive or
// scale is negative.
func (d Decimal) DivRound(n int64, scale int32) Decimal {
	if n <= 0 || scale < 0 {
		panic("money: DivRound needs a positive divisor and scale")
	}
	num, div := new(big.Int).Set(d.c()), big.NewInt(n)
	if shift := int64(scale) - int64(d.scale); shift >= 0 {
		num.Mul(num, new(big.Int).Exp(bigTen, big.NewInt(shift), nil))
	} else {
		div.Mul(div, new(big.Int).Exp(bigTen, big.NewInt(-shift), nil))
	}
	q, r := new(big.Int).QuoRem(num, div, new(big.Int))
	twice := new(big.Int).Abs(r)
	twice.Lsh(twice, 1)
	if c := twice.Cmp(div); c > 0 || c == 0 && q.Bit(0) == 1 {
		if num.Sign() < 0 {
			q.Sub(q, big.NewInt(1))
		} else {
			q.Add(q, big.NewInt(1))
		}
	}
	return Decimal{coef: q, scale: scale}
}

// Average returns m / n at the currency's minor units (the amount's own scale
// for a currency without known ones), ties to even. n must be positive.
func (m Money) Average(n int) Money {
	scale, ok := m.currency.MinorUnits()
	if !ok {
		scale = m.amount.scale
	}
	return Money{amount: m.amount.DivRound(int64(n), scale), currency: m.currency}
}
