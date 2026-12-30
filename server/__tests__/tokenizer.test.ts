import { describe, expect, it } from 'vitest';
import { Tokenizer } from '../embeddings/tokenizer.ts';

describe('tokenizer (WordPiece, BPE, Unigram)', () => {
  it('encodes and batches WordPiece sequences with padding and truncation', () => {
    const tok = Tokenizer.fromJson({
      normalizer: { lowercase: true },
      model: {
        type: 'WordPiece',
        unk_token: '[UNK]',
        continuing_subword_prefix: '##',
        vocab: {
          '[PAD]': 0,
          '[UNK]': 1,
          '[CLS]': 2,
          '[SEP]': 3,
          quantum: 4,
          phys: 5,
          '##ics': 6,
          field: 7,
        },
      },
    });

    const single = tok.encode('Quantum Physics', 10);
    expect(Array.from(single.inputIds)).toEqual([2n, 4n, 5n, 6n, 3n]);
    expect(Array.from(single.attentionMask)).toEqual([1n, 1n, 1n, 1n, 1n]);

    const batch = tok.encodeBatch(['quantum', 'quantum physics field'], 4);
    expect(batch.batchSize).toBe(2);
    expect(batch.seqLen).toBe(4);
    // First row right-padded with [PAD]=0, attentionMask=0
    expect(Array.from(batch.inputIds.slice(0, 4))).toEqual([2n, 4n, 3n, 0n]);
    expect(Array.from(batch.attentionMask.slice(0, 4))).toEqual([1n, 1n, 1n, 0n]);
    // Second row truncated to maxLength=4 (CLS + 2 body + SEP)
    expect(Array.from(batch.inputIds.slice(4, 8))).toEqual([2n, 4n, 5n, 3n]);
  });

  it('encodes BPE merges and Unigram subwords', () => {
    const bpe = Tokenizer.fromJson({
      model: {
        type: 'BPE',
        vocab: {
          '<|endoftext|>': 0,
          a: 1,
          b: 2,
          ab: 3,
          'Ġc': 4,
        },
        merges: ['a b'],
      },
    });
    const bpeEnc = bpe.encode('ab c', 10);
    expect(Array.from(bpeEnc.inputIds)).toEqual([3n, 4n, 0n]);

    const uni = Tokenizer.fromJson({
      model: {
        type: 'Unigram',
        unk_id: 0,
        vocab: [
          ['<unk>', 0],
          ['<s>', 0],
          ['</s>', 0],
          ['▁hello', -1],
          ['▁world', -1],
        ],
      },
    });
    const uniEnc = uni.encode('hello world', 10);
    expect(Array.from(uniEnc.inputIds)).toEqual([1n, 3n, 4n, 2n]);

    // BPE preserves newline tokens as 'Ċ' for instruction-prefixed prompts
    const bpeNewline = Tokenizer.fromJson({
      model: {
        type: 'BPE',
        vocab: {
          '<|endoftext|>': 0,
          'a': 1,
          'Ċ': 2,
          'b': 3,
        },
        merges: [],
      },
    });
    expect(Array.from(bpeNewline.encode('a\nb', 10).inputIds)).toEqual([1n, 2n, 3n, 0n]);

    // Unigram handles long unbroken strings quickly (bounded inner window)
    const start = Date.now();
    const longEnc = uni.encode('x'.repeat(2000), 64);
    expect(longEnc.inputIds.length).toBeLessThanOrEqual(64);
    expect(Date.now() - start).toBeLessThan(500);
  });
});
