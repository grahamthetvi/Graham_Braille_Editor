# Math Translation Strategy

Both math codes start the same way:

1. **Input:** LaTeX in `$$…$$` (display) or `\(…\)` (inline).
2. **KaTeX** renders that LaTeX to MathML (`output: 'mathml'`).

Then they split.

## Nemeth: Speech Rule Engine

3. **Speech Rule Engine** produces Nemeth (`domain: 'nemeth'`, `modality: 'braille'`).
4. The Nemeth is wrapped with UEB Nemeth passage indicators for literary context.

`nemeth.ctb` (and the other liblouisutdml math tables in the registry) are **not**
used for forward Nemeth. They expect liblouisutdml semantic actions on MathML, not
raw KaTeX MathML via `lou_translate`. `nemeth.ctb` **is** used to **back-translate**
SRE Nemeth passages.

## UEB: liblouis `en-ueb-math.ctb`

SRE 5 has no UEB braille rules: asking it for "UEB" ran its English *speech* rules
and produced text such as `plusplusx212` for `x^2+\frac{1}{2}`. UEB math therefore
uses the tables liblouis already ships:

3. `client/src/utils/uebMath.ts` walks the KaTeX MathML and writes liblouis's
   "common linear format": print characters plus the private-use markers defined
   in `en-ueb-math.ctb` (which `en-ueb-g1.ctb` and `en-ueb-g2.ctb` include):

   | Marker | UEB | Meaning |
   |---|---|---|
   | U+F500 … U+F503 … U+F501 | ⠷ … ⠨⠌ … ⠾ | general fraction |
   | U+F32A … U+F32B | ⠩ … ⠬ | radical |
   | U+F32C | ⠩⠔⠣ | radical with a grouped index |
   | U+F321 / U+F320 | ⠔⠣ / ⠢⠣ | grouped superscript / subscript |
   | U+F323 / U+F322 | ⠨⠔⠣ / ⠨⠢⠣ | grouped directly above / below |
   | U+F326 | ⠣ | grouping open |

   The table's closing-group rule is commented out and its "remove unneeded
   grouping" passes do not match this input, so `uebMath.ts` decides grouping
   itself (a level indicator covers the next *item*: a number, one letter, a
   fraction, a radical or a bracketed group; anything longer is grouped). It
   writes the cells the table lacks as Unicode braille, which the tables pass
   through: grouping close ⠜, one-item ⠔ ⠢ ⠨⠔ ⠨⠢, bar-over ⠱, and simple
   numeric fractions ⠼⠁⠌⠃.
4. liblouis translates that string with the document's UEB table (Grade 1 for
   a Grade 1 document, otherwise Grade 2), with the `no_contract` typeform on
   math so names like `sin` are not contracted while grade 1 indicators are
   still added (`x` alone → ⠰⠭). `\text{…}` keeps normal contraction.
   Numbers, numeric indicators, operation and comparison signs, Greek letters
   and capitals all come from the liblouis tables.

Spacing follows common UEB practice: comparison signs (`=`, `<`, `≤`, `→`, `∈`, …)
are spaced, operation signs are not, and nothing is spaced inside scripts,
fractions or radicals. Arrays (`cases`, matrices) have no linear UEB form and are
read row by row.

`client/src/utils/uebMath.liblouis.test.ts` runs a corpus of expressions through the
real liblouis WASM and checks the BRF for both grades; it also fails if any
symbol is undefined in the tables (liblouis would drop it silently).

Constants and wrappers live in `client/src/utils/mathBraille.ts`. The worker comments must stay consistent with this file.
