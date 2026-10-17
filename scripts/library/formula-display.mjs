// Write a metric's `formula.display` from its `formula.ast`, so the text people review
// and the tree the engine runs can never disagree (docs/library-extraction-guide.md, 公式).
//
// AST nodes used by the libraries:
//   {ref: id}                        a measure or metric, shown by its `name`
//   {const: n}                       a number
//   {op: 'add'|'sub'|'mul'|'div', args: [...]}   n-ary for add/mul/sub, binary for div
//   {op: 'min', args: [...]}         shown as min(a, b)
// Operators are written + − × ÷ and parentheses follow precedence, so `a − (b + c)` keeps its
// brackets and `a ÷ (b ÷ c)` is not flattened.

const SYMBOL = { add: ' + ', sub: ' − ', mul: ' × ', div: ' ÷ ' }
const PRECEDENCE = { add: 1, sub: 1, mul: 2, div: 2 }

/** @param nameOf (id) => display name of the measure or metric with that id */
export function formulaDisplay(ast, nameOf) {
  const prec = node => PRECEDENCE[node.op] ?? 3

  const show = node => {
    if (node.ref !== undefined) return nameOf(node.ref)
    if (node.const !== undefined) return String(node.const)
    if (node.op === 'min') return `min(${node.args.map(show).join(', ')})`
    if (!SYMBOL[node.op]) throw new Error(`公式节点的运算符未知：${JSON.stringify(node.op)}`)
    const parts = node.args.map((arg, i) => {
      const text = show(arg)
      // Left operand: brackets only when it binds weaker. Right operands of a non-associative
      // operator (− ÷), and a ÷ under ×, also need brackets at equal precedence.
      const weaker = prec(arg) < prec(node)
      const equalOnRight = i > 0 && prec(arg) === prec(node) && (node.op === 'sub' || node.op === 'div' || (node.op === 'mul' && arg.op === 'div'))
      return weaker || equalOnRight ? `(${text})` : text
    })
    return parts.join(SYMBOL[node.op])
  }
  return show(ast)
}
