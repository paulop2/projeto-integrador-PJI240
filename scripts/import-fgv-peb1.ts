#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

import { catalogManifestSchema, type CatalogManifest } from '../src/contracts/catalog';
import {
  packageDescriptor,
  serializePackage,
  upsertFgvPeb1Manifest,
} from '../src/data/catalog-builder';
import {
  FGV_PEB1_EXAM,
  fgvExtractedDocumentSchema,
  normalizeFgvPeb1Edition,
  type FgvIgnoredAsset,
  type FgvRejection,
} from '../src/data/fgv-concursos-normalizer';

const sourcePdfSpecSchema = z.object({
  fileName: z.string().min(1),
  url: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const sourceEditionSpecSchema = z.object({
  editionId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  label: z.string().min(1),
  year: z.number().int().min(1900).max(3000),
  organ: z.string().min(1),
  role: z.string().min(1),
  booklet: z.string().min(1),
  answerKeyStatus: z.enum(['definitivo', 'preliminar']),
  sourcePage: z.string().url(),
  cargoPattern: z.string().min(1),
  examPdf: sourcePdfSpecSchema,
  answerKeyPdf: sourcePdfSpecSchema,
});

const sourceManifestSchema = z.object({
  schemaVersion: z.literal(1),
  board: z.literal('fgv'),
  editions: z.array(sourceEditionSpecSchema).min(1),
});

export interface FgvPeb1ImportOptions {
  sourcesFile: string;
  pdfDir: string;
  download: boolean;
  outputRoot: string;
  version: number;
  report: string | null;
  python: string;
  onlyEditions: readonly string[] | null;
}

const KNOWN_VALUE_FLAGS = new Set([
  '--sources',
  '--pdf-dir',
  '--output',
  '--version',
  '--report',
  '--python',
  '--edition',
]);

const positiveInteger = (raw: string | undefined, flag: string): number => {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${flag} exige um inteiro positivo`);
  return value;
};

export const parseFgvPeb1Args = (args: readonly string[]): FgvPeb1ImportOptions => {
  const values = new Map<string, string>();
  const editions: string[] = [];
  let download = false;

  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === '--download') {
      download = true;
      continue;
    }
    if (!flag?.startsWith('--')) throw new Error(`argumento desconhecido: ${flag ?? ''}`);
    if (!KNOWN_VALUE_FLAGS.has(flag)) throw new Error(`opção desconhecida: ${flag}`);
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${flag} exige um valor`);
    if (flag === '--edition') editions.push(value);
    else values.set(flag, value);
    index += 1;
  }

  return {
    sourcesFile: resolve(values.get('--sources') ?? 'docs/research/data/fgv-peb1-sources.json'),
    pdfDir: resolve(values.get('--pdf-dir') ?? join(tmpdir(), 'maratona-fgv-peb1-pdfs')),
    download,
    outputRoot: resolve(values.get('--output') ?? 'public/data'),
    version: positiveInteger(values.get('--version') ?? '1', '--version'),
    report: values.get('--report') ? resolve(values.get('--report') as string) : null,
    python: values.get('--python') ?? 'python',
    onlyEditions: editions.length > 0 ? editions : null,
  };
};

const writeAtomic = async (path: string, body: string | Uint8Array): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  await writeFile(temporary, body);
  await rename(temporary, path);
};

const sha256Buffer = (buffer: Uint8Array): string =>
  createHash('sha256').update(buffer).digest('hex');

const ensurePdf = async (
  pdfDir: string,
  spec: z.infer<typeof sourcePdfSpecSchema>,
  allowDownload: boolean,
): Promise<string> => {
  const target = join(pdfDir, spec.fileName);
  if (!existsSync(target)) {
    if (!allowDownload) {
      throw new Error(
        `PDF ausente em ${target}; forneça --pdf-dir com os arquivos ou use --download`,
      );
    }
    await mkdir(pdfDir, { recursive: true });
    const response = await fetch(spec.url, { headers: { 'User-Agent': 'Maratona-Importer/1.0' } });
    if (!response.ok) {
      throw new Error(`falha ao baixar ${spec.url}: HTTP ${response.status}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const actual = sha256Buffer(bytes);
    if (actual !== spec.sha256) {
      throw new Error(
        `SHA-256 de ${spec.fileName} não confere após download: ${actual} != ${spec.sha256}`,
      );
    }
    await writeAtomic(target, bytes);
    return target;
  }

  const existing = await readFile(target);
  const actual = sha256Buffer(existing);
  if (actual !== spec.sha256) {
    throw new Error(`SHA-256 de ${target} não confere: ${actual} != ${spec.sha256}`);
  }
  return target;
};

const resolveInside = (root: string, relativePath: string): string => {
  const base = resolve(root);
  const target = resolve(base, relativePath);
  if (target !== base && !target.startsWith(`${base}${sep}`)) {
    throw new Error(`caminho fora do diretório de dados: ${relativePath}`);
  }
  return target;
};

const readExistingManifest = async (manifestPath: string): Promise<CatalogManifest | null> => {
  if (!existsSync(manifestPath)) return null;
  const raw = await readFile(manifestPath, 'utf8');
  return catalogManifestSchema.parse(JSON.parse(raw));
};

const listRelativeFiles = async (dir: string, prefix: string): Promise<string[]> => {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      results.push(...(await listRelativeFiles(join(dir, entry.name), rel)));
    } else {
      results.push(rel);
    }
  }
  return results.sort();
};

export interface FgvPeb1ImportReport {
  readonly generatedBy: string;
  readonly board: 'fgv';
  readonly examId: typeof FGV_PEB1_EXAM.id;
  readonly sourcesFile: string;
  readonly summary: {
    readonly editionCount: number;
    readonly sourceQuestionCount: number;
    readonly publishedQuestionCount: number;
    readonly rejectionCount: number;
    readonly publishedAssetCount: number;
    readonly ignoredAssetCount: number;
  };
  readonly editions: ReadonlyArray<{
    readonly editionId: string;
    readonly label: string;
    readonly year: number;
    readonly organ: string;
    readonly role: string;
    readonly booklet: string;
    readonly answerKeyStatus: 'definitivo' | 'preliminar';
    readonly sourcePage: string;
    readonly examPdf: { readonly fileName: string; readonly url: string; readonly sha256: string };
    readonly answerKeyPdf: {
      readonly fileName: string;
      readonly url: string;
      readonly sha256: string;
    };
    readonly matchedAnswerKeyHeader: string;
    readonly sourceQuestionCount: number;
    readonly questionCount: number;
    readonly byteSize: number;
    readonly sha256: string;
    readonly assetCount: number;
    readonly rejections: readonly FgvRejection[];
    readonly ignoredAssets: readonly FgvIgnoredAsset[];
  }>;
}

export const runFgvPeb1Import = async (
  options: FgvPeb1ImportOptions,
): Promise<FgvPeb1ImportReport> => {
  const sourceManifest = sourceManifestSchema.parse(
    JSON.parse(await readFile(options.sourcesFile, 'utf8')),
  );
  const selectedEditions = options.onlyEditions
    ? sourceManifest.editions.filter((ed) => options.onlyEditions?.includes(ed.editionId))
    : sourceManifest.editions;

  if (selectedEditions.length === 0) {
    throw new Error('nenhuma edição selecionada para importação');
  }

  const extractorScript = resolve('scripts/extract-fgv-pdf.py');
  const workDir = await mkdtemp(join(tmpdir(), 'maratona-fgv-extract-'));
  const manifestPath = join(options.outputRoot, 'manifest.json');
  let manifest = await readExistingManifest(manifestPath);

  const reportEditions: FgvPeb1ImportReport['editions'][number][] = [];

  try {
    for (const edition of selectedEditions) {
      const examPdfPath = await ensurePdf(options.pdfDir, edition.examPdf, options.download);
      const keyPdfPath = await ensurePdf(options.pdfDir, edition.answerKeyPdf, options.download);

      const extractedJsonPath = join(workDir, `${edition.editionId}.json`);
      const tempAssetsEditionDir = join(workDir, 'assets', edition.editionId);

      execFileSync(
        options.python,
        [
          extractorScript,
          '--exam-pdf',
          examPdfPath,
          '--answer-key-pdf',
          keyPdfPath,
          '--cargo-pattern',
          edition.cargoPattern,
          '--edition-id',
          edition.editionId,
          '--expected-exam-sha256',
          edition.examPdf.sha256,
          '--expected-key-sha256',
          edition.answerKeyPdf.sha256,
          '--assets-dir',
          tempAssetsEditionDir,
          '--out',
          extractedJsonPath,
        ],
        { stdio: 'pipe' },
      );

      const extracted = fgvExtractedDocumentSchema.parse(
        JSON.parse(await readFile(extractedJsonPath, 'utf8')),
      );
      const availableAssets = new Set(
        await listRelativeFiles(tempAssetsEditionDir, edition.editionId),
      );
      const normalized = normalizeFgvPeb1Edition(extracted, {
        year: edition.year,
        availableAssetFiles: availableAssets,
      });

      const body = serializePackage(normalized.package);
      const descriptor = await packageDescriptor(normalized.package, body, options.version);

      // Copy ONLY referenced assets for this edition (clean stale files first)
      const publicEditionAssetsDir = resolveInside(
        options.outputRoot,
        join(FGV_PEB1_EXAM.id, 'assets', edition.editionId),
      );
      await rm(publicEditionAssetsDir, { recursive: true, force: true });

      for (const assetUrl of normalized.referencedAssets) {
        const relativeAfterAssets = assetUrl.replace(`/data/${FGV_PEB1_EXAM.id}/assets/`, '');
        const srcPath = join(workDir, 'assets', relativeAfterAssets);
        const destPath = resolveInside(options.outputRoot, assetUrl.replace(/^\/data\//, ''));
        await mkdir(dirname(destPath), { recursive: true });
        await copyFile(srcPath, destPath);
      }

      const packageDest = resolveInside(options.outputRoot, descriptor.url.replace(/^\/data\//, ''));
      await writeAtomic(packageDest, body);

      manifest = upsertFgvPeb1Manifest(manifest, descriptor, {
        label: edition.label,
        year: edition.year,
      });

      reportEditions.push({
        editionId: edition.editionId,
        label: edition.label,
        year: edition.year,
        organ: edition.organ,
        role: edition.role,
        booklet: edition.booklet,
        answerKeyStatus: edition.answerKeyStatus,
        sourcePage: edition.sourcePage,
        examPdf: {
          fileName: edition.examPdf.fileName,
          url: edition.examPdf.url,
          sha256: `sha256:${edition.examPdf.sha256}`,
        },
        answerKeyPdf: {
          fileName: edition.answerKeyPdf.fileName,
          url: edition.answerKeyPdf.url,
          sha256: `sha256:${edition.answerKeyPdf.sha256}`,
        },
        matchedAnswerKeyHeader: extracted.answerKey.matchedHeader,
        sourceQuestionCount: extracted.answerKey.questionCount,
        questionCount: descriptor.questionCount,
        byteSize: descriptor.byteSize,
        sha256: descriptor.sha256,
        assetCount: normalized.referencedAssets.length,
        rejections: normalized.rejections,
        ignoredAssets: normalized.ignoredAssets,
      });
    }

    if (manifest) {
      await writeAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    }

    const report: FgvPeb1ImportReport = {
      generatedBy: 'scripts/import-fgv-peb1.ts',
      board: 'fgv',
      examId: FGV_PEB1_EXAM.id,
      sourcesFile: 'docs/research/data/fgv-peb1-sources.json',
      summary: {
        editionCount: reportEditions.length,
        sourceQuestionCount: reportEditions.reduce((sum, e) => sum + e.sourceQuestionCount, 0),
        publishedQuestionCount: reportEditions.reduce((sum, e) => sum + e.questionCount, 0),
        rejectionCount: reportEditions.reduce((sum, e) => sum + e.rejections.length, 0),
        publishedAssetCount: reportEditions.reduce((sum, e) => sum + e.assetCount, 0),
        ignoredAssetCount: reportEditions.reduce((sum, e) => sum + e.ignoredAssets.length, 0),
      },
      editions: reportEditions,
    };

    if (options.report) {
      await writeAtomic(options.report, `${JSON.stringify(report, null, 2)}\n`);
    }

    return report;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
};

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Uso: pnpm run import:fgv-peb1 -- [opções]

Opções:
  --sources ARQUIVO   Manifesto JSON de fontes FGV PEB I (padrão: docs/research/data/fgv-peb1-sources.json).
  --pdf-dir DIR       Diretório local dos PDFs oficiais (padrão: pasta temporária do sistema).
  --download          Baixa os PDFs ausentes diretamente das URLs oficiais e confere SHA-256.
  --output DIR        Diretório público de dados (padrão: public/data).
  --version N         Versão crescente dos pacotes (padrão: 1).
  --report ARQUIVO    Grava o relatório de importação em JSON.
  --edition ID        Importa apenas a edição especificada (pode repetir).
  --python BIN        Executável Python com PyMuPDF/fitz (padrão: python).
`);
    process.exit(0);
  }

  const options = parseFgvPeb1Args(args);
  const report = await runFgvPeb1Import(options);
  console.log(
    `FGV PEB I import concluído: ${report.summary.editionCount} edições, ${report.summary.publishedQuestionCount}/${report.summary.sourceQuestionCount} questões publicadas, ${report.summary.rejectionCount} rejeições, ${report.summary.publishedAssetCount} assets.`,
  );
}
