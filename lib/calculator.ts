// Safe arithmetic evaluator (no eval!).
// ---------- calculator (no eval! eval on model output would be a security hole) ----------
// Tiny recursive-descent parser: expr = term (('+'|'-') term)*, etc.
export function calculate(expression: string): number {
  const src = expression.replace(/\s+/g, "");
  if (!/^[0-9+\-*/%^().]*$/.test(src) || src.length === 0 || src.length > 200) {
    throw new Error("Only numbers and + - * / % ^ ( ) are allowed");
  }
  let pos = 0;
  const peek = () => src[pos];

  function parseExpr(): number {
    let v = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = src[pos++];
      const r = parseTerm();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  function parseTerm(): number {
    let v = parsePower();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = src[pos++];
      const r = parsePower();
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }
  function parsePower(): number {
    const base = parseUnary();
    if (peek() === "^") {
      pos++;
      return Math.pow(base, parsePower()); // right-associative
    }
    return base;
  }
  function parseUnary(): number {
    if (peek() === "-") {
      pos++;
      return -parseUnary();
    }
    if (peek() === "+") {
      pos++;
      return parseUnary();
    }
    return parseAtom();
  }
  function parseAtom(): number {
    if (peek() === "(") {
      pos++;
      const v = parseExpr();
      if (src[pos++] !== ")") throw new Error("Missing closing parenthesis");
      return v;
    }
    const m = /^[0-9]*\.?[0-9]+/.exec(src.slice(pos));
    if (!m) throw new Error(`Unexpected character at position ${pos}`);
    pos += m[0].length;
    return parseFloat(m[0]);
  }

  const result = parseExpr();
  if (pos !== src.length) throw new Error(`Unexpected character at position ${pos}`);
  if (!Number.isFinite(result)) throw new Error("Result is not a finite number");
  return result;
}
