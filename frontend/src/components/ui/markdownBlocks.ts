/**
 * A streaming answer's Markdown, cut into top-level blocks (components/ui/Markdown.tsx): the
 * finished blocks are drawn once and kept, only the last one (still being written) is parsed
 * again with each new piece of text. Parsing the whole answer for every token made a long
 * running answer cost more with every line (spec 30 §3, running-chat performance).
 *
 * A cut is made at a blank line that is followed by a line starting at the margin, outside a
 * fenced code block (``` or ~~~) and a $$ math block. So a list item's indented continuation, an
 * indented code block and a fenced block that holds blank lines stay whole. Joined back together,
 * the blocks are the text.
 */
export function splitBlocks(text: string): string[] {
  const lines = text.split('\n')
  const blocks: string[] = []
  let start = 0
  let fence: string | null = null
  let math = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (opener && opener[1][0] === fence[0] && opener[1].length >= fence.length && line.trim() === opener[1]) fence = null
      continue
    }
    if (opener) {
      fence = opener[1]
      continue
    }
    if (line.trim() === '$$') {
      math = !math
      continue
    }
    if (math) continue
    // A blank line, then one at the margin (not a continuation, not indented code): a new block.
    const next = lines[i + 1]
    if (line.trim() === '' && next !== undefined && next.trim() !== '' && !/^\s/.test(next) && i > start) {
      blocks.push(lines.slice(start, i + 1).join('\n') + '\n')
      start = i + 1
    }
  }
  blocks.push(lines.slice(start).join('\n'))
  return blocks
}
