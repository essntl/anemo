import { describe, expect, it } from 'vitest'
import { splitBlocks } from './markdownBlocks'

describe('a streaming answer cut into top-level blocks', () => {
  it('cuts at blank lines between paragraphs, headings and lists; joined, it is the text', () => {
    const text = '# Plan\n\nFirst we read.\nThen we write.\n\n- one\n- two\n\nDone'
    const blocks = splitBlocks(text)
    expect(blocks).toEqual(['# Plan\n\n', 'First we read.\nThen we write.\n\n', '- one\n- two\n\n', 'Done'])
    expect(blocks.join('')).toBe(text)
  })

  it('keeps a fenced code block with blank lines whole, and what follows it apart', () => {
    const text = 'Here:\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nAfter'
    expect(splitBlocks(text)).toEqual(['Here:\n\n', '```ts\nconst a = 1\n\nconst b = 2\n```\n\n', 'After'])
  })

  it('an unfinished fence (still streaming) keeps the rest in the last block', () => {
    const text = 'Intro\n\n~~~\nline\n\nmore'
    expect(splitBlocks(text)).toEqual(['Intro\n\n', '~~~\nline\n\nmore'])
  })

  it('does not cut an indented continuation or a $$ block', () => {
    expect(splitBlocks('- item\n\n  still the item\n\nnext')).toEqual(['- item\n\n  still the item\n\n', 'next'])
    expect(splitBlocks('$$\na\n\nb\n$$\n\nend')).toEqual(['$$\na\n\nb\n$$\n\n', 'end'])
  })

  it('a text without blank lines is one block', () => {
    expect(splitBlocks('just one line')).toEqual(['just one line'])
    expect(splitBlocks('')).toEqual([''])
  })
})
