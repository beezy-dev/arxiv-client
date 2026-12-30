import { readFileSync } from 'node:fs';

export interface EncodedSequence {
  inputIds: BigInt64Array;
  attentionMask: BigInt64Array;
  tokenTypeIds: BigInt64Array;
}

export interface EncodedBatch {
  inputIds: BigInt64Array;
  attentionMask: BigInt64Array;
  tokenTypeIds: BigInt64Array;
  batchSize: number;
  seqLen: number;
}

interface AddedTokenJson {
  id: number;
  content: string;
  special?: boolean;
}

interface TokenizerJson {
  model?: {
    type?: 'WordPiece' | 'BPE' | 'Unigram' | string;
    vocab?: Record<string, number> | Array<[string, number]>;
    merges?: Array<string | [string, string]>;
    unk_token?: string;
    continuing_subword_prefix?: string;
    unk_id?: number;
  };
  normalizer?: {
    lowercase?: boolean;
    normalizers?: Array<{ lowercase?: boolean; type?: string }>;
  };
  added_tokens?: AddedTokenJson[];
}

function shouldLowercase(json: TokenizerJson): boolean {
  if (json.normalizer?.lowercase === true) return true;
  if (Array.isArray(json.normalizer?.normalizers)) {
    return json.normalizer.normalizers.some((n) => n.lowercase === true);
  }
  return false;
}

function splitWordsAndPunct(text: string): string[] {
  const out: string[] = [];
  const re = /[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push(m[0]);
  }
  return out;
}

/**
 * Zero-dependency HuggingFace `tokenizer.json` encoder supporting WordPiece (Nomic),
 * BPE (Qwen3), and Unigram (XLM-RoBERTa / Jina) tokenizers for ONNX Runtime inference.
 */
export class Tokenizer {
  readonly modelType: 'WordPiece' | 'BPE' | 'Unigram';
  readonly vocab: Map<string, number>;
  readonly unigramScores: Map<string, number>;
  readonly bpeRanks: Map<string, number>;
  readonly lowercase: boolean;
  readonly continuingPrefix: string;
  readonly unkId: number;
  readonly padId: number;
  readonly bosId: number | null;
  readonly eosId: number | null;
  readonly addedTokens: Map<string, number>;

  constructor(json: TokenizerJson) {
    const rawType = json.model?.type ?? 'WordPiece';
    this.modelType =
      rawType === 'BPE' ? 'BPE' : rawType === 'Unigram' ? 'Unigram' : 'WordPiece';
    this.vocab = new Map<string, number>();
    this.unigramScores = new Map<string, number>();
    this.bpeRanks = new Map<string, number>();
    this.addedTokens = new Map<string, number>();
    this.lowercase = shouldLowercase(json);
    this.continuingPrefix = json.model?.continuing_subword_prefix ?? '##';

    const rawVocab = json.model?.vocab;
    if (Array.isArray(rawVocab)) {
      for (let i = 0; i < rawVocab.length; i += 1) {
        const [token, score] = rawVocab[i];
        this.vocab.set(token, i);
        this.unigramScores.set(token, Number(score));
      }
    } else if (rawVocab && typeof rawVocab === 'object') {
      for (const [token, id] of Object.entries(rawVocab)) {
        this.vocab.set(token, Number(id));
      }
    }

    if (Array.isArray(json.added_tokens)) {
      for (const tok of json.added_tokens) {
        this.vocab.set(tok.content, tok.id);
        this.addedTokens.set(tok.content, tok.id);
      }
    }

    if (Array.isArray(json.model?.merges)) {
      for (let i = 0; i < json.model.merges.length; i += 1) {
        const entry = json.model.merges[i];
        const key = Array.isArray(entry) ? `${entry[0]} ${entry[1]}` : entry;
        this.bpeRanks.set(key, i);
      }
    }

    const unkToken = json.model?.unk_token;
    const unkFromId =
      typeof json.model?.unk_id === 'number' ? json.model.unk_id : undefined;
    this.unkId =
      (unkToken ? this.vocab.get(unkToken) : undefined) ??
      unkFromId ??
      this.vocab.get('[UNK]') ??
      this.vocab.get('<unk>') ??
      0;

    this.padId =
      this.vocab.get('[PAD]') ??
      this.vocab.get('<pad>') ??
      this.vocab.get('<|endoftext|>') ??
      0;

    if (this.modelType === 'WordPiece') {
      this.bosId = this.vocab.get('[CLS]') ?? null;
      this.eosId = this.vocab.get('[SEP]') ?? null;
    } else if (this.modelType === 'Unigram') {
      this.bosId = this.vocab.get('<s>') ?? null;
      this.eosId = this.vocab.get('</s>') ?? null;
    } else {
      this.bosId = this.vocab.get('<s>') ?? null;
      this.eosId =
        this.vocab.get('<|endoftext|>') ?? this.vocab.get('</s>') ?? null;
    }
  }

  static fromJson(json: TokenizerJson): Tokenizer {
    return new Tokenizer(json);
  }

  static fromFile(filePath: string): Tokenizer {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as TokenizerJson;
    return new Tokenizer(raw);
  }

  private encodeWordPiece(text: string): number[] {
    const ids: number[] = [];
    for (const word of splitWordsAndPunct(text)) {
      if (this.vocab.has(word)) {
        ids.push(this.vocab.get(word)!);
        continue;
      }
      let start = 0;
      const chars = Array.from(word);
      const pieces: number[] = [];
      let bad = false;

      while (start < chars.length) {
        let end = chars.length;
        let found: number | undefined;
        while (end > start) {
          const piece =
            (start > 0 ? this.continuingPrefix : '') +
            chars.slice(start, end).join('');
          const id = this.vocab.get(piece);
          if (id !== undefined) {
            found = id;
            break;
          }
          end -= 1;
        }
        if (found === undefined) {
          bad = true;
          break;
        }
        pieces.push(found);
        start = end;
      }

      if (bad) {
        ids.push(this.unkId);
      } else {
        ids.push(...pieces);
      }
    }
    return ids;
  }

  private encodeBpe(text: string): number[] {
    const ids: number[] = [];
    const hasNewlineToken = this.vocab.has('Ċ');
    const chunks = text.match(/[^\S\r\n]+|\r?\n|\S+/g) ?? [];

    for (let cIdx = 0; cIdx < chunks.length; cIdx += 1) {
      const chunk = chunks[cIdx];
      if (chunk === '\n' || chunk === '\r\n') {
        if (hasNewlineToken) {
          ids.push(this.vocab.get('Ċ')!);
        }
        continue;
      }
      if (/^[ \t]+$/.test(chunk)) {
        continue;
      }
      const prefixed =
        cIdx > 0 && /^[ \t]+$/.test(chunks[cIdx - 1])
          ? `Ġ${chunk}`
          : chunk;

      if (this.vocab.has(prefixed)) {
        ids.push(this.vocab.get(prefixed)!);
        continue;
      }

      let symbols = Array.from(prefixed);
      while (symbols.length > 1) {
        let bestRank = Number.POSITIVE_INFINITY;
        let bestIdx = -1;
        for (let i = 0; i < symbols.length - 1; i += 1) {
          const rank = this.bpeRanks.get(`${symbols[i]} ${symbols[i + 1]}`);
          if (rank !== undefined && rank < bestRank) {
            bestRank = rank;
            bestIdx = i;
          }
        }
        if (bestIdx === -1) break;
        const merged = symbols[bestIdx] + symbols[bestIdx + 1];
        symbols = [
          ...symbols.slice(0, bestIdx),
          merged,
          ...symbols.slice(bestIdx + 2),
        ];
      }

      for (const sym of symbols) {
        const id = this.vocab.get(sym);
        ids.push(id !== undefined ? id : this.unkId);
      }
    }

    return ids;
  }

  private encodeUnigram(text: string): number[] {
    const ids: number[] = [];
    const words = text.trim().split(/\s+/).filter(Boolean);
    for (const word of words) {
      const piece = `▁${word}`;
      const chars = Array.from(piece);
      const n = chars.length;
      const bestScore = new Float64Array(n + 1).fill(-Infinity);
      const bestPrev = new Int32Array(n + 1).fill(-1);
      const bestId = new Int32Array(n + 1).fill(this.unkId);
      bestScore[0] = 0;

      for (let i = 0; i < n; i += 1) {
        if (bestScore[i] === -Infinity) continue;
        let matched = false;
        const maxEnd = Math.min(n, i + 32);
        for (let j = i + 1; j <= maxEnd; j += 1) {
          const sub = chars.slice(i, j).join('');
          const id = this.vocab.get(sub);
          if (id !== undefined) {
            matched = true;
            const score = this.unigramScores.get(sub) ?? -1;
            const candidate = bestScore[i] + score;
            if (candidate > bestScore[j]) {
              bestScore[j] = candidate;
              bestPrev[j] = i;
              bestId[j] = id;
            }
          }
        }
        if (!matched) {
          const candidate = bestScore[i] - 100;
          if (candidate > bestScore[i + 1]) {
            bestScore[i + 1] = candidate;
            bestPrev[i + 1] = i;
            bestId[i + 1] = this.unkId;
          }
        }
      }

      const wordIds: number[] = [];
      let cursor = n;
      while (cursor > 0 && bestPrev[cursor] !== -1) {
        wordIds.push(bestId[cursor]);
        cursor = bestPrev[cursor];
      }
      wordIds.reverse();
      ids.push(...wordIds);
    }
    return ids;
  }

  encode(text: string, maxLength = 512): EncodedSequence {
    const normalized = this.lowercase ? text.toLowerCase() : text;
    let bodyIds: number[];

    if (this.modelType === 'BPE') {
      bodyIds = this.encodeBpe(normalized);
    } else if (this.modelType === 'Unigram') {
      bodyIds = this.encodeUnigram(normalized);
    } else {
      bodyIds = this.encodeWordPiece(normalized);
    }

    const reserved = (this.bosId !== null ? 1 : 0) + (this.eosId !== null ? 1 : 0);
    const maxBody = Math.max(0, maxLength - reserved);
    if (bodyIds.length > maxBody) {
      bodyIds = bodyIds.slice(0, maxBody);
    }

    const finalIds: number[] = [];
    if (this.bosId !== null) finalIds.push(this.bosId);
    finalIds.push(...bodyIds);
    if (this.eosId !== null) finalIds.push(this.eosId);
    if (finalIds.length === 0) finalIds.push(this.padId);

    const inputIds = new BigInt64Array(finalIds.length);
    const attentionMask = new BigInt64Array(finalIds.length);
    const tokenTypeIds = new BigInt64Array(finalIds.length);

    for (let i = 0; i < finalIds.length; i += 1) {
      inputIds[i] = BigInt(finalIds[i]);
      attentionMask[i] = 1n;
      tokenTypeIds[i] = 0n;
    }

    return { inputIds, attentionMask, tokenTypeIds };
  }

  encodeBatch(texts: string[], maxLength = 512): EncodedBatch {
    const encoded = texts.map((t) => this.encode(t, maxLength));
    const batchSize = encoded.length;
    const seqLen = encoded.reduce((m, s) => Math.max(m, s.inputIds.length), 1);

    const inputIds = new BigInt64Array(batchSize * seqLen);
    const attentionMask = new BigInt64Array(batchSize * seqLen);
    const tokenTypeIds = new BigInt64Array(batchSize * seqLen);

    for (let b = 0; b < batchSize; b += 1) {
      const seq = encoded[b];
      const base = b * seqLen;
      for (let i = 0; i < seqLen; i += 1) {
        if (i < seq.inputIds.length) {
          inputIds[base + i] = seq.inputIds[i];
          attentionMask[base + i] = seq.attentionMask[i];
          tokenTypeIds[base + i] = seq.tokenTypeIds[i];
        } else {
          inputIds[base + i] = BigInt(this.padId);
          attentionMask[base + i] = 0n;
          tokenTypeIds[base + i] = 0n;
        }
      }
    }

    return { inputIds, attentionMask, tokenTypeIds, batchSize, seqLen };
  }
}
