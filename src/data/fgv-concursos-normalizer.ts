import { z } from 'zod';

import type { Alternative, Question, QuestionPackage } from '../contracts/question';
import { questionPackageSchema, questionSchema } from '../contracts/question';

/**
 * Pure normalizer for FGV Conhecimento objective exam extractions (produced by
 * `scripts/extract-fgv-pdf.py`) into the runtime `single-choice` contract.
 *
 * It never touches the filesystem and never invents text, subjects, answers or
 * images. Annulled questions, image-only alternatives, missing assets and any
 * structural anomalies are rejected and reported explicitly.
 */

export const FGV_PEB1_INSTITUTION = {
  id: 'fgv',
  name: 'Fundação Getulio Vargas (FGV Conhecimento)',
} as const;

export const FGV_PEB1_EXAM = {
  id: 'fgv-peb1',
  institutionId: FGV_PEB1_INSTITUTION.id,
  name: 'FGV — Concursos PEB I',
  category: 'concurso' as const,
} as const;

export const FGV_PEB1_SUBJECT_NAMES: Readonly<Record<string, string>> = {
  portuguese: 'Língua Portuguesa',
  mathematics: 'Matemática',
  history: 'História',
  geography: 'Geografia',
  'ciencias-naturais': 'Ciências da Natureza',
  'legislacao-educacional': 'Legislação Educacional',
  'conhecimentos-pedagogicos': 'Conhecimentos Pedagógicos e Fundamentos',
  'conhecimentos-especificos-peb1': 'Conhecimentos Específicos — PEB I',
  'ensino-lingua-portuguesa': 'Ensino de Língua Portuguesa',
  'ensino-matematica': 'Ensino de Matemática',
  'referencial-curricular': 'Referencial Curricular',
  'raciocinio-logico': 'Raciocínio Lógico',
  atualidades: 'Atualidades',
};

const fgvExtractedAlternativeSchema = z.object({
  letter: z.enum(['A', 'B', 'C', 'D', 'E']),
  text: z.string(),
});

const fgvExtractedQuestionSchema = z.object({
  number: z.number().int().positive(),
  module: z.string().nullable(),
  subject: z.string().min(1),
  page: z.number().int().positive(),
  context: z.string(),
  alternatives: z.array(fgvExtractedAlternativeSchema),
  files: z.array(z.string()),
  stemImageCount: z.number().int().nonnegative(),
  alternativeImageCount: z.number().int().nonnegative(),
});

const fgvPdfProvenanceSchema = z.object({
  fileName: z.string().min(1),
  sha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  byteSize: z.number().int().nonnegative(),
});

export const fgvExtractedDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  board: z.literal('fgv'),
  editionId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  provenance: z.object({
    examPdf: fgvPdfProvenanceSchema,
    answerKeyPdf: fgvPdfProvenanceSchema,
  }),
  answerKey: z.object({
    matchedHeader: z.string().min(1),
    page: z.number().int().positive(),
    questionCount: z.number().int().positive(),
    annulled: z.array(z.number().int().positive()),
    answers: z.record(z.string(), z.string()),
  }),
  exam: z.object({
    pageCount: z.number().int().positive(),
    discursiveStartPage: z.number().int().positive().nullable(),
    extractedQuestionCount: z.number().int().nonnegative(),
    unassignedImageCount: z.number().int().nonnegative(),
    exportedAssets: z.array(z.string()),
    questions: z.array(fgvExtractedQuestionSchema),
  }),
});

export type FgvExtractedDocument = z.infer<typeof fgvExtractedDocumentSchema>;
export type FgvExtractedQuestion = z.infer<typeof fgvExtractedQuestionSchema>;

export type FgvRejectionReason =
  | 'annulled-in-answer-key'
  | 'missing-answer'
  | 'invalid-answer'
  | 'alternative-image-unsupported'
  | 'incomplete-alternatives'
  | 'missing-context'
  | 'missing-asset'
  | 'invalid-asset-path'
  | 'duplicate-question-id'
  | 'contract-violation';

export interface FgvRejection {
  readonly editionId: string;
  readonly number: number;
  readonly reason: FgvRejectionReason;
  readonly detail: string;
}

export interface FgvIgnoredAsset {
  readonly path: string;
  readonly reason: 'rejected-question-image' | 'orphan-file';
}

export interface FgvNormalizationResult {
  readonly editionId: string;
  readonly year: number;
  readonly package: QuestionPackage;
  readonly rejections: readonly FgvRejection[];
  readonly referencedAssets: readonly string[];
  readonly ignoredAssets: readonly FgvIgnoredAsset[];
}

export interface FgvNormalizationOptions {
  readonly year: number;
  readonly availableAssetFiles?: ReadonlySet<string>;
}

const normalizeKey = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const mapFgvPeb1SubjectId = (rawSubject: string): string => {
  const key = normalizeKey(rawSubject);
  if (key.includes('ensino da lingua portuguesa') || key.includes('ensino de lingua portuguesa')) {
    return 'ensino-lingua-portuguesa';
  }
  if (key.includes('ensino da matematica') || key.includes('ensino de matematica')) {
    return 'ensino-matematica';
  }
  if (key === 'lingua portuguesa' || key === 'portugues') return 'portuguese';
  if (key === 'matematica') return 'mathematics';
  if (key === 'historia') return 'history';
  if (key === 'geografia') return 'geography';
  if (key.includes('ciencias da natureza') || key === 'ciencias') return 'ciencias-naturais';
  if (key.includes('legislacao')) return 'legislacao-educacional';
  if (key.includes('pedagogic') || key.includes('fundamentos da educacao')) {
    return 'conhecimentos-pedagogicos';
  }
  if (key.includes('referencial curricular')) return 'referencial-curricular';
  if (key.includes('raciocinio logico')) return 'raciocinio-logico';
  if (key.includes('atualidades')) return 'atualidades';
  if (key.includes('conhecimentos especificos')) return 'conhecimentos-especificos-peb1';
  return key.replace(/\s+/g, '-') || 'conhecimentos-especificos-peb1';
};

const isSafeRelativeAsset = (relativePath: string): boolean =>
  relativePath.length > 0 &&
  !relativePath.startsWith('/') &&
  !/^[A-Za-z]:/.test(relativePath) &&
  !relativePath.split('/').some((segment) => segment === '..');

export const fgvPeb1AssetUrl = (relativeAssetPath: string): string =>
  `/data/${FGV_PEB1_EXAM.id}/assets/${relativeAssetPath.replaceAll('\\', '/')}`;

export const normalizeFgvPeb1Edition = (
  rawDocument: FgvExtractedDocument,
  options: FgvNormalizationOptions,
): FgvNormalizationResult => {
  const doc = fgvExtractedDocumentSchema.parse(rawDocument);
  const { editionId } = doc;
  const { year, availableAssetFiles } = options;

  const questions: Question[] = [];
  const rejections: FgvRejection[] = [];
  const seenIds = new Set<string>();
  const referencedRelativeAssets = new Set<string>();
  const rejectedRelativeAssets = new Set<string>();

  const reject = (
    question: FgvExtractedQuestion,
    reason: FgvRejectionReason,
    detail: string,
  ): void => {
    rejections.push({ editionId, number: question.number, reason, detail });
    for (const file of question.files) rejectedRelativeAssets.add(file.replaceAll('\\', '/'));
  };

  for (const rawQuestion of doc.exam.questions) {
    const answerRaw = doc.answerKey.answers[String(rawQuestion.number)];
    if (answerRaw === undefined) {
      reject(rawQuestion, 'missing-answer', `questão ${rawQuestion.number} ausente no gabarito`);
      continue;
    }

    if (answerRaw === '*' || answerRaw === 'ANULADA' || answerRaw === 'NULA') {
      reject(
        rawQuestion,
        'annulled-in-answer-key',
        `questão ${rawQuestion.number} anulada no gabarito oficial (${doc.answerKey.matchedHeader})`,
      );
      continue;
    }

    if (rawQuestion.alternativeImageCount > 0) {
      reject(
        rawQuestion,
        'alternative-image-unsupported',
        `questão ${rawQuestion.number} possui ${rawQuestion.alternativeImageCount} imagem(ns) nas alternativas`,
      );
      continue;
    }

    if (rawQuestion.alternatives.length < 2) {
      reject(
        rawQuestion,
        'incomplete-alternatives',
        `questão ${rawQuestion.number} possui apenas ${rawQuestion.alternatives.length} alternativa(s)`,
      );
      continue;
    }

    const emptyAlternative = rawQuestion.alternatives.find(({ text }) => text.trim().length === 0);
    if (emptyAlternative) {
      reject(
        rawQuestion,
        'incomplete-alternatives',
        `alternativa ${emptyAlternative.letter} sem texto utilizável`,
      );
      continue;
    }

    const normalizedAssets: string[] = [];
    let assetError: { reason: FgvRejectionReason; detail: string } | null = null;
    for (const file of rawQuestion.files) {
      const cleanPath = file.replaceAll('\\', '/');
      if (!isSafeRelativeAsset(cleanPath)) {
        assetError = { reason: 'invalid-asset-path', detail: `caminho de asset inválido: ${file}` };
        break;
      }
      if (availableAssetFiles && !availableAssetFiles.has(cleanPath)) {
        assetError = { reason: 'missing-asset', detail: `asset não encontrado em disco: ${cleanPath}` };
        break;
      }
      normalizedAssets.push(cleanPath);
    }
    if (assetError) {
      reject(rawQuestion, assetError.reason, assetError.detail);
      continue;
    }

    const trimmedContext = rawQuestion.context.trim();
    if (trimmedContext.length === 0 && normalizedAssets.length === 0) {
      reject(rawQuestion, 'missing-context', `questão ${rawQuestion.number} sem enunciado ou imagem`);
      continue;
    }

    const alternatives: Alternative[] = rawQuestion.alternatives.map((alt) => ({
      id: alt.letter.toLowerCase(),
      label: alt.letter,
      text: alt.text.trim(),
      file: null,
    }));

    const answerId = answerRaw.trim().toLowerCase();
    if (!alternatives.some(({ id }) => id === answerId)) {
      reject(
        rawQuestion,
        'invalid-answer',
        `gabarito "${answerRaw}" não corresponde a nenhuma alternativa da questão ${rawQuestion.number}`,
      );
      continue;
    }

    const id = `${FGV_PEB1_EXAM.id}-${editionId}-q${rawQuestion.number}`;
    if (seenIds.has(id)) {
      reject(rawQuestion, 'duplicate-question-id', `identificador duplicado ${id}`);
      continue;
    }

    const candidate: Question = {
      id,
      institutionId: FGV_PEB1_INSTITUTION.id,
      examId: FGV_PEB1_EXAM.id,
      editionId,
      year,
      subjectId: mapFgvPeb1SubjectId(rawQuestion.subject),
      language: null,
      kind: 'single-choice',
      context: trimmedContext.length > 0 ? trimmedContext : null,
      files: normalizedAssets.map(fgvPeb1AssetUrl),
      alternativesIntroduction: null,
      alternatives,
      answer: { optionIds: [answerId] },
    };

    const parsed = questionSchema.safeParse(candidate);
    if (!parsed.success) {
      reject(
        rawQuestion,
        'contract-violation',
        parsed.error.issues.map(({ message }) => message).join('; '),
      );
      continue;
    }

    seenIds.add(id);
    for (const rel of normalizedAssets) referencedRelativeAssets.add(rel);
    questions.push(parsed.data);
  }

  const questionPackage = questionPackageSchema.parse({
    schemaVersion: 1,
    packageId: editionId,
    institutionId: FGV_PEB1_INSTITUTION.id,
    examId: FGV_PEB1_EXAM.id,
    editionId,
    questions,
  });

  const ignoredAssets: FgvIgnoredAsset[] = [];
  const exported = new Set(doc.exam.exportedAssets.map((p) => p.replaceAll('\\', '/')));
  const allKnown = availableAssetFiles ? new Set([...exported, ...availableAssetFiles]) : exported;

  for (const rel of [...allKnown].sort()) {
    if (referencedRelativeAssets.has(rel)) continue;
    ignoredAssets.push({
      path: rel,
      reason: rejectedRelativeAssets.has(rel) ? 'rejected-question-image' : 'orphan-file',
    });
  }

  return {
    editionId,
    year,
    package: questionPackage,
    rejections,
    referencedAssets: [...referencedRelativeAssets].sort().map(fgvPeb1AssetUrl),
    ignoredAssets,
  };
};
