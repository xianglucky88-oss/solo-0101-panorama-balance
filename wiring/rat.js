// 精确有理数：工单目标与校光参数均为简单分数（1/2、1/8、3/4、7/4 …），
// “均无容差”的回读判定必须用精确比较，不能走浮点。
// 码值 c∈{0,255} 时 c/255 分别为 0、1，全部光度项都落在有理数域内。

function gcd(a, b) {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

export class Rat {
  constructor(n, d = 1n) {
    n = typeof n === 'bigint' ? n : BigInt(n);
    d = typeof d === 'bigint' ? d : BigInt(d);
    if (d === 0n) throw new Error('有理数分母不能为 0');
    if (d < 0n) { n = -n; d = -d; }
    const g = gcd(n, d);
    this.n = n / g;
    this.d = d / g;
  }

  /** 从 "7/4"、"1"、"0" 或 Rat 构造。 */
  static from(v) {
    if (v instanceof Rat) return v;
    if (typeof v === 'bigint') return new Rat(v);
    if (typeof v === 'number') return Rat.from(String(v));
    const s = String(v).trim();
    if (s.includes('/')) {
      const [a, b] = s.split('/');
      return new Rat(BigInt(a.trim()), BigInt(b.trim()));
    }
    return new Rat(BigInt(s));
  }

  add(o) { return new Rat(this.n * o.d + o.n * this.d, this.d * o.d); }
  sub(o) { return new Rat(this.n * o.d - o.n * this.d, this.d * o.d); }
  mul(o) { return new Rat(this.n * o.n, this.d * o.d); }
  div(o) { return new Rat(this.n * o.d, this.d * o.n); }
  abs() { return this.n < 0n ? new Rat(-this.n, this.d) : this; }
  neg() { return new Rat(-this.n, this.d); }

  cmp(o) {
    const lhs = this.n * o.d;
    const rhs = o.n * this.d;
    return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
  }
  eq(o) { return this.cmp(o) === 0; }
  get isZero() { return this.n === 0n; }

  toString() { return this.d === 1n ? this.n.toString() : `${this.n}/${this.d}`; }
  toJSON() { return this.toString(); }
}

export const ZERO = new Rat(0);
export const ONE = new Rat(1);

/**
 * 码值 -> 未裁线性光（含零码黑位，伽马一）：
 *   L(c) = black + fullIncrement * (c / 255)
 * 不做 [0,1] 截断：重叠投影相加后允许出现 7/4 这类超满程值。
 * 本工单所有校光参数 gamma 均为 1；非 1 伽马不属于本任务。
 */
export function codeToLight(code, cal) {
  if (cal.gamma !== 1) throw new Error(`精确求解仅支持伽马一，收到 gamma=${cal.gamma}`);
  const frac = new Rat(BigInt(Math.trunc(code)), 255n);
  return cal.black.add(cal.fullIncrement.mul(frac));
}
