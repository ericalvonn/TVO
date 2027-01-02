/**
 * Planning numbers for estimated taxes, from what came in, what was spent and the
 * rates the owner chose. Not tax advice, and never what anyone files.
 */

export interface Period {
  /** 2027-1 to 2027-4. */
  key: string;
  year: number;
  name: string;
  from: string;
  to: string;
  /** When the federal payment is due. */
  due: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

/** Holidays that can move a tax date: Martin Luther King Jr. Day, and Emancipation Day in Washington, DC. */
function holiday(d: Date): boolean {
  const [m, day, w] = [d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCDay()];
  if (m === 1 && w === 1 && day >= 15 && day <= 21) return true;
  return (
    m === 4 &&
    ((day === 16 && w > 0 && w < 6) || (day === 15 && w === 5) || (day === 17 && w === 1))
  );
}
/** A due date on a weekend or holiday moves to the next working day. */
export function nextWorkday(d: Date): string {
  const x = new Date(d);
  while (x.getUTCDay() === 0 || x.getUTCDay() === 6 || holiday(x)) x.setUTCDate(x.getUTCDate() + 1);
  return iso(x);
}

/** The IRS's four estimated-tax periods, which aren't even quarters. */
export function periods(year: number): Period[] {
  return [
    ["January through March", 1, 3, utc(year, 4, 15)],
    ["April and May", 4, 5, utc(year, 6, 15)],
    ["June through August", 6, 8, utc(year, 9, 15)],
    ["September through December", 9, 12, utc(year + 1, 1, 15)],
  ].map(([name, a, b, due], i) => ({
    key: `${year}-${i + 1}`,
    year,
    name: name as string,
    from: iso(utc(year, a as number, 1)),
    to: iso(new Date(Date.UTC(year, b as number, 0))),
    due: nextWorkday(due as Date),
  }));
}

export function periodFor(key: string): Period | undefined {
  const m = /^(20\d{2})-([1-4])$/.exec(key);
  return m ? periods(Number(m[1]))[Number(m[2]) - 1] : undefined;
}

/** The period to look at today: the next one with a payment due. */
export function currentPeriod(today: string): Period {
  const y = Number(today.slice(0, 4));
  return [...periods(y - 1), ...periods(y)].find((p) => p.due >= today)!;
}

/** The next payment dates, soonest first. */
export function nextDates(today: string, n: number): Period[] {
  const y = Number(today.slice(0, 4));
  return [...periods(y - 1), ...periods(y), ...periods(y + 1)]
    .filter((p) => p.due >= today)
    .slice(0, n);
}

export interface Rates {
  federal: number;
  state: number;
  sales: number;
  /** Percent of what they sell that is taxed. */
  taxableShare: number;
}

export function estimate(received: number, spent: number, r: Rates) {
  const profit = Math.max(0, received - spent);
  const taxable = Math.round((received * r.taxableShare) / 100);
  const of = (base: number, rate: number) => Math.round((base * rate) / 100);
  const federal = of(profit, r.federal);
  const state = of(profit, r.state);
  const sales = of(taxable, r.sales);
  return { profit, taxable, federal, state, sales, total: federal + state + sales };
}
