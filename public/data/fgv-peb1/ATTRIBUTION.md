# Atribuição — FGV Conhecimento (Concursos PEB I)

As questões dos pacotes desta pasta são de titularidade da **Fundação Getulio
Vargas (FGV Conhecimento)** e dos respectivos órgãos municipais contratantes,
extraídas diretamente dos cadernos de provas oficiais (Tipo 1) e gabaritos
definitivos públicos disponibilizados em `https://conhecimento.fgv.br`.

Atribuição exigida: **FGV Conhecimento / órgão contratante** (por edição/ano):

- Prefeitura Municipal de Salvador (BA) — 2026 — Professor Municipal I (Educação Infantil ao 5º Ano)
- Prefeitura Municipal de Vitória / SEME (ES) — 2024 — PEB I (Educação Infantil) e PEB II (Ensino Fundamental)
- Prefeitura Municipal de São Lourenço da Mata / SME (PE) — 2024 — Professor Multidisciplinar (Educação Infantil e Anos Iniciais)
- Prefeitura Municipal de São José dos Campos (SP) — 2023 — Professor I
- Prefeitura Municipal de Jaboatão dos Guararapes / SME (PE) — 2023 — Professor 1

Consulte `docs/research/concursos-peb1-sources.md` e
`docs/research/data/fgv-peb1-sources.json` para URLs oficiais, SHA-256 e
condições de uso, e `docs/research/data/fgv-peb1-import-report.json` para
contagens, rejeições e assets ignorados.

> A publicação aqui preserva a atribuição e a proveniência das provas oficiais,
> mas a checagem de obras de terceiros embutidas em cada questão e o sign-off
> editorial do mantenedor permanecem pendentes antes de qualquer uso público
> amplo.

O importador (`scripts/import-fgv-peb1.ts`, usando `scripts/extract-fgv-pdf.py`
e `src/data/fgv-concursos-normalizer.ts`) não altera editorialmente enunciados,
alternativas ou gabaritos: apenas verifica o SHA-256 dos PDFs oficiais, extrai
as questões objetivas da camada textual nativa, recorta imagens de apoio do
enunciado, rejeita explicitamente questões anuladas ou com imagens nas
alternativas e valida o contrato de runtime.
