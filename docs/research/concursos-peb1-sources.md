# Fontes públicas de concursos para PEB I (Educação Infantil e Anos Iniciais)

Levantamento da sub-issue [#75](https://github.com/paulop2/projeto-integrador-PJI240/issues/75), pertencente à epic [#2 — Importação e normalização de novas bancas](https://github.com/paulop2/projeto-integrador-PJI240/issues/2).

## Objetivo e avaliação das bancas

O objetivo é disponibilizar questões objetivas recentes de concursos públicos para **PEB I / Professor de Educação Infantil e Anos Iniciais** (`category: 'concurso'`) no catálogo offline do Maratona, a partir de fontes públicas reproduzíveis e verificadas por SHA-256, sem contornar mecanismos de controle de acesso.

Verificação das bancas avaliadas em 2026-12-05:

| Banca | Situação de acesso público | Decisão nesta entrega |
| ----- | -------------------------- | --------------------- |
| **FCC** (Fundação Carlos Chagas) | O portal oficial (`concursosfcc.com.br`) não mantém cadernos antigos abertos fora do Portal do Candidato; o espelho público no PCI Concursos protege os downloads de PDF com **Cloudflare Turnstile**. O repositório aberto `GabrielRF/QuestoesDeConcursoBot` não contém questões da FCC. | Fora da coleta automatizada (não contornar Turnstile). Pode ser importada futuramente se os PDFs oficiais forem fornecidos localmente pelo mantenedor. |
| **Vunesp** | O portal oficial (`vunesp.com.br`, ex.: `PCAM2403` — Prefeitura de Campinas Edital 1/2025) redireciona a aba *Provas e Gabaritos* para `/Conta/Login` (área restrita do candidato). | Fora da coleta automatizada (exige autenticação). |
| **FGV Conhecimento** (`conhecimento.fgv.br`) | Publica **abertamente, sem login e sem CAPTCHA**, cadernos de prova oficiais (PDF nativo com camada de texto digital) e **gabaritos definitivos** de concursos municipais recentes (2023–2026) para PEB I / Educação Infantil / Anos Iniciais. | **Selecionada** para a primeira entrega de concursos PEB I (`examId: 'fgv-peb1'`). |

## Fontes oficiais selecionadas (FGV Conhecimento — 2023 a 2026)

Todas as 6 edições selecionadas estão fixadas por URL oficial e SHA-256 em [`docs/research/data/fgv-peb1-sources.json`](./data/fgv-peb1-sources.json). Nenhum PDF bruto entra no repositório.

| `editionId` | Órgão / Ano | Cargo | Caderno | Questões objetivas | Gabarito |
| ----------- | ----------- | ----- | ------- | ------------------ | -------- |
| `fgv-salvador-2026-peb1` | Prefeitura de Salvador (BA) — 2026 | Professor Municipal I — Educação Infantil ao 5º Ano | Tipo 1 | 70 | Definitivo (`gabarito-definitivo-pms.pdf`) |
| `fgv-vitoria-2024-peb1` | SEME Vitória (ES) — 2024 | PEB I — Educação Infantil | Tipo 1 — Branca | 60 | Definitivo (`smevitoria2024_gabarito_definitivo.pdf`) |
| `fgv-vitoria-2024-peb2` | SEME Vitória (ES) — 2024 | PEB II — Ensino Fundamental (Anos Iniciais) | Tipo 1 — Branca | 60 | Definitivo (`smevitoria2024_gabarito_definitivo.pdf`) |
| `fgv-sao-lourenco-2024-peb1` | SME São Lourenço da Mata (PE) — 2024 | Professor Multidisciplinar (Ed. Infantil e Anos Iniciais) | Tipo 1 — Branca | 50 | Definitivo (`smesaolourenco2024_gabarito_definitivo_dfds3sd.pdf`) |
| `fgv-sjc-2023-prof1` | Prefeitura de São José dos Campos (SP) — 2023 | Professor I | Tipo 1 — Branca | 60 | Definitivo (`sjceducacao2023_gabaritodefinitivo_20240110.pdf`) |
| `fgv-jaboatao-2023-prof1` | SME Jaboatão dos Guararapes (PE) — 2023 | Professor 1 | Tipo 1 — Branca | 70 | Definitivo (`prefeitura-jaboatao-gabarito-definitivo.pdf`) |

## Estrutura observada e anomalias tratadas

- **Layout dos cadernos:** todos os 6 PDFs são documentos A4 digitais de duas colunas (texto nativo selecionável via PyMuPDF/`fitz`), com 5 alternativas (`(A)` a `(E)`) e seção discursiva/redação ao final — descartada explicitamente na segmentação.
- **Formatos de gabarito definitivo:** a FGV utiliza dois formatos tabulares nos PDFs de gabarito definitivo (faixas de 20 números seguidas de 20 letras em 2023–2024, e pares intercalados `número letra` em Salvador 2026). Questões anuladas aparecem explicitamente como `*` e são rejeitadas (`annulled-in-answer-key`), nunca preenchidas por suposição.
- **Imagens embutidas:** imagens de apoio no enunciado (charges, cartazes, gráficos, mapas) são recortadas do PDF original como PNG local sob `/data/fgv-peb1/assets/{editionId}/` apenas para questões aprovadas. Questões com imagens nas alternativas (ex.: questão 57 de São José dos Campos 2023) são explicitamente rejeitadas (`alternative-image-unsupported`) em vez de publicar alternativas vazias.
- **Questões compartilhadas entre cargos:** Vitória 2024 PEB I (Educação Infantil) e PEB II (Ensino Fundamental) compartilham o bloco de Conhecimentos Gerais (Língua Portuguesa e Legislação Educacional) e diferem nas 40 questões de Conhecimentos Específicos; cada edição preserva seu `editionId` e IDs globais distintos (`fgv-peb1-{editionId}-q{numero}`).

## Condições de uso e atribuição

O conteúdo das questões é de titularidade da **Fundação Getulio Vargas (FGV Conhecimento)** e dos respectivos entes municipais contratantes. A publicação segue a mesma política registrada para as demais bancas do repositório (`public/data/README.md`): preservação integral de atribuição e proveniência (URLs e SHA-256) em `public/data/fgv-peb1/ATTRIBUTION.md`, sem alteração editorial dos enunciados ou gabaritos, permanecendo pendente de revisão editorial/sign-off do mantenedor quanto a obras de terceiros embutidas antes de qualquer uso público amplo.
