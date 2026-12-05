import { describe, expect, it } from 'vitest';

import {
  FGV_PEB1_EXAM,
  FGV_PEB1_INSTITUTION,
  mapFgvPeb1SubjectId,
  normalizeFgvPeb1Edition,
  type FgvExtractedDocument,
} from '../src/data/fgv-concursos-normalizer';
import { packageDescriptor, serializePackage, upsertFgvPeb1Manifest } from '../src/data/catalog-builder';

const sampleDoc = (
  overrides: Partial<FgvExtractedDocument> = {},
): FgvExtractedDocument => ({
  schemaVersion: 1,
  board: 'fgv',
  editionId: 'fgv-sample-2026-peb1',
  provenance: {
    examPdf: {
      fileName: 'sample-prova.pdf',
      sha256: `sha256:${'a'.repeat(64)}`,
      byteSize: 1024,
    },
    answerKeyPdf: {
      fileName: 'sample-gabarito.pdf',
      sha256: `sha256:${'b'.repeat(64)}`,
      byteSize: 512,
    },
  },
  answerKey: {
    matchedHeader: 'Professor I - TIPO 1',
    page: 1,
    questionCount: 2,
    annulled: [],
    answers: { '1': 'B', '2': 'D' },
  },
  exam: {
    pageCount: 10,
    discursiveStartPage: 9,
    extractedQuestionCount: 2,
    unassignedImageCount: 0,
    exportedAssets: ['fgv-sample-2026-peb1/q1-0.png'],
    questions: [
      {
        number: 1,
        module: 'Conhecimentos Gerais',
        subject: 'Língua Portuguesa',
        page: 2,
        context: 'Observe a imagem e responda à questão.',
        alternatives: [
          { letter: 'A', text: 'Primeira opção' },
          { letter: 'B', text: 'Segunda opção' },
          { letter: 'C', text: 'Terceira opção' },
          { letter: 'D', text: 'Quarta opção' },
          { letter: 'E', text: 'Quinta opção' },
        ],
        files: ['fgv-sample-2026-peb1/q1-0.png'],
        stemImageCount: 1,
        alternativeImageCount: 0,
      },
      {
        number: 2,
        module: 'Conhecimentos Específicos',
        subject: 'Legislação Educacional',
        page: 3,
        context: 'De acordo com a LDB (Lei nº 9.394/1996), assinale a correta.',
        alternatives: [
          { letter: 'A', text: 'Opção A' },
          { letter: 'B', text: 'Opção B' },
          { letter: 'C', text: 'Opção C' },
          { letter: 'D', text: 'Opção D' },
          { letter: 'E', text: 'Opção E' },
        ],
        files: [],
        stemImageCount: 0,
        alternativeImageCount: 0,
      },
    ],
  },
  ...overrides,
});

describe('FGV PEB I normalizer', () => {
  it('maps PEB I subjects cleanly to canonical kebab-case identifiers', () => {
    expect(mapFgvPeb1SubjectId('Língua Portuguesa')).toBe('portuguese');
    expect(mapFgvPeb1SubjectId('Legislação Educacional')).toBe('legislacao-educacional');
    expect(mapFgvPeb1SubjectId('Legislação Específica')).toBe('legislacao-educacional');
    expect(mapFgvPeb1SubjectId('Fundamentos da Educação')).toBe('conhecimentos-pedagogicos');
    expect(mapFgvPeb1SubjectId('Conhecimentos Pedagógicos')).toBe('conhecimentos-pedagogicos');
    expect(
      mapFgvPeb1SubjectId('Fundamentos Teóricos e Metodológicos de Ensino da Língua Portuguesa'),
    ).toBe('ensino-lingua-portuguesa');
    expect(
      mapFgvPeb1SubjectId('Fundamentos Teóricos e Metodológicos de Ensino da Matemática'),
    ).toBe('ensino-matematica');
    expect(mapFgvPeb1SubjectId('Conhecimentos Específicos')).toBe('conhecimentos-especificos-peb1');
    expect(mapFgvPeb1SubjectId('Ciências da Natureza')).toBe('ciencias-naturais');
  });

  it('normalizes valid objective questions and builds a concurso catalog entry', async () => {
    const result = normalizeFgvPeb1Edition(sampleDoc(), {
      year: 2026,
      availableAssetFiles: new Set(['fgv-sample-2026-peb1/q1-0.png']),
    });

    expect(result.rejections).toEqual([]);
    expect(result.ignoredAssets).toEqual([]);
    expect(result.package.institutionId).toBe(FGV_PEB1_INSTITUTION.id);
    expect(result.package.examId).toBe(FGV_PEB1_EXAM.id);
    expect(result.package.questions).toHaveLength(2);
    expect(result.package.questions[0]?.id).toBe('fgv-peb1-fgv-sample-2026-peb1-q1');
    expect(result.package.questions[0]?.files).toEqual([
      '/data/fgv-peb1/assets/fgv-sample-2026-peb1/q1-0.png',
    ]);
    expect(result.package.questions[0]?.answer.optionIds).toEqual(['b']);
    expect(result.package.questions[1]?.subjectId).toBe('legislacao-educacional');

    const body = serializePackage(result.package);
    const descriptor = await packageDescriptor(result.package, body, 1);
    const manifest = upsertFgvPeb1Manifest(null, descriptor, {
      label: 'Amostra PEB I 2026',
      year: 2026,
    });

    expect(manifest.exams[0]?.category).toBe('concurso');
    expect(manifest.institutions[0]?.id).toBe('fgv');
    expect(manifest.subjects.map(({ id }) => id)).toEqual([
      'legislacao-educacional',
      'portuguese',
    ]);
  });

  it('explicitly rejects annulled questions and ignores their assets', () => {
    const doc = sampleDoc({
      answerKey: {
        matchedHeader: 'Professor I - TIPO 1',
        page: 1,
        questionCount: 2,
        annulled: [1],
        answers: { '1': '*', '2': 'D' },
      },
    });

    const result = normalizeFgvPeb1Edition(doc, {
      year: 2026,
      availableAssetFiles: new Set(['fgv-sample-2026-peb1/q1-0.png']),
    });

    expect(result.package.questions.map(({ id }) => id)).toEqual([
      'fgv-peb1-fgv-sample-2026-peb1-q2',
    ]);
    expect(result.rejections).toEqual([
      {
        editionId: 'fgv-sample-2026-peb1',
        number: 1,
        reason: 'annulled-in-answer-key',
        detail: expect.stringContaining('questão 1 anulada'),
      },
    ]);
    expect(result.referencedAssets).toEqual([]);
    expect(result.ignoredAssets).toEqual([
      { path: 'fgv-sample-2026-peb1/q1-0.png', reason: 'rejected-question-image' },
    ]);
  });

  it('rejects questions with unsupported image alternatives or missing assets', () => {
    const base = sampleDoc();
    const doc = sampleDoc({
      exam: {
        ...base.exam,
        questions: [
          { ...base.exam.questions[0]!, files: ['fgv-sample-2026-peb1/missing.png'] },
          { ...base.exam.questions[1]!, alternativeImageCount: 4 },
        ],
      },
    });

    const result = normalizeFgvPeb1Edition(doc, {
      year: 2026,
      availableAssetFiles: new Set(['fgv-sample-2026-peb1/q1-0.png']),
    });

    expect(result.package.questions).toHaveLength(0);
    expect(result.rejections.map(({ number, reason }) => [number, reason])).toEqual([
      [1, 'missing-asset'],
      [2, 'alternative-image-unsupported'],
    ]);
    expect(result.ignoredAssets).toEqual([
      { path: 'fgv-sample-2026-peb1/q1-0.png', reason: 'orphan-file' },
    ]);
  });
});
