// A small, safe calculator for the palette: "12*3", "2^10", "(5+3)/2", "15% of 80", "sqrt 2".
// No eval: a hand-written tokenizer and recursive-descent parser over numbers and operators.

const FUNCTIONS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  ln: Math.log,
  log: Math.log10,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
};

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };

type Token = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'id'; v: string } | { t: '(' } | { t: ')' };

function tokenize(src: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const m = /^(\d[\d,]*\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
      if (!m) return null;
      tokens.push({ t: 'num', v: Number(m[0].replace(/,/g, '')) });
      i += m[0].length;
      continue;
    }
    if (/[a-z]/i.test(ch)) {
      const m = /^[a-z]+/i.exec(src.slice(i))!;
      tokens.push({ t: 'id', v: m[0].toLowerCase() });
      i += m[0].length;
      continue;
    }
    if ('+-*/^%×÷'.includes(ch)) {
      tokens.push({ t: 'op', v: ch === '×' ? '*' : ch === '÷' ? '/' : ch });
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ t: ch });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

/** Returns the formatted result, or null when the text is not an arithmetic expression. */
export function calculate(input: string): string | null {
  const text = input.trim().replace(/^=\s*/, '');
  if (text === '' || !/\d/.test(text) || !/[+\-*/^%×÷]|\b(sqrt|abs|round|floor|ceil|ln|log|sin|cos|tan|of)\b/i.test(text)) return null;
  const percentOf = /^(\d+(?:\.\d+)?)\s*%\s*of\s*(.+)$/i.exec(text);
  const tokens = tokenize(percentOf ? percentOf[2]! : text);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const fail = (): never => {
    throw new Error('parse');
  };

  const primary = (): number => {
    const tok = next();
    if (!tok) return fail();
    if (tok.t === 'num') return tok.v;
    if (tok.t === '(') {
      const value = expression();
      if (next()?.t !== ')') return fail();
      return value;
    }
    if (tok.t === 'op' && tok.v === '-') return -unary();
    if (tok.t === 'op' && tok.v === '+') return unary();
    if (tok.t === 'id') {
      if (tok.v in CONSTANTS) return CONSTANTS[tok.v]!;
      const fn = FUNCTIONS[tok.v];
      if (!fn) return fail();
      const arg = peek()?.t === '(' ? primary() : unary();
      return fn(arg);
    }
    return fail();
  };
  const unary = (): number => primary();
  const power = (): number => {
    const base = unary();
    const tok = peek();
    if (tok?.t === 'op' && tok.v === '^') {
      next();
      return base ** power();
    }
    return base;
  };
  const postfix = (): number => {
    let value = power();
    while (peek()?.t === 'op' && (peek() as { v: string }).v === '%' && (pos + 1 >= tokens.length || tokens[pos + 1]?.t === 'op' || tokens[pos + 1]?.t === ')')) {
      next();
      value /= 100;
    }
    return value;
  };
  const term = (): number => {
    let value = postfix();
    for (;;) {
      const tok = peek();
      if (tok?.t === 'op' && (tok.v === '*' || tok.v === '/' || tok.v === '%')) {
        next();
        const rhs = postfix();
        value = tok.v === '*' ? value * rhs : tok.v === '/' ? value / rhs : value % rhs;
      } else return value;
    }
  };
  const expression = (): number => {
    let value = term();
    for (;;) {
      const tok = peek();
      if (tok?.t === 'op' && (tok.v === '+' || tok.v === '-')) {
        next();
        const rhs = term();
        value = tok.v === '+' ? value + rhs : value - rhs;
      } else return value;
    }
  };

  try {
    let value = expression();
    if (pos !== tokens.length) return null;
    if (percentOf) value = (Number(percentOf[1]) / 100) * value;
    if (!Number.isFinite(value)) return null;
    return format(value);
  } catch {
    return null;
  }
}

function format(value: number): string {
  if (Number.isInteger(value)) return value.toLocaleString('en-US');
  const rounded = Number(value.toPrecision(12));
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 10 });
}
