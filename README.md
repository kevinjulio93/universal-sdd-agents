# 🚀 Universal SDD Agents: Multi-Agent & Multi-Harness Engineering Ecosystem

[![Spec-Driven Development](https://img.shields.io/badge/Methodology-Spec--Driven%20Development%20(SDD)-blue.svg)](#-filosofía-spec-driven-development-sdd)
[![Quality Gates](https://img.shields.io/badge/Quality%20Gates-G0%20to%20G5-brightgreen.svg)](#-matriz-de-quality-gates-g0-a-g5)
[![Deterministic First](https://img.shields.io/badge/Validation-Delta%20%26%20Evidence-orange.svg)](#-ahorro-de-tokens-deterministic-first-llm-last)
[![Multi-Harness](https://img.shields.io/badge/Harnesses-Antigravity%20%7C%20Cursor%20%7C%20Claude%20Code%20%7C%20Windsurf%20%7C%20OpenCode-purple.svg)](#-compatibilidad-multi-harness)

Repositorio canónico (**Single Source of Truth**) de un equipo de ingeniería de **13 agentes**, gobernado por **Spec-Driven Development (SDD)** y **Quality Gates G0–G5**. Separa descubrimiento Pre-G0, coordinación, arquitectura, planificación, implementación aislada y revisión adversarial; utiliza **baseline con o sin Git**, **worktrees híbridos**, **contexto persistente del proyecto**, **sesiones reutilizables** y **evidencias verificables sobre cada delta**.

---

## 📑 Tabla de Contenidos
1. [Filosofía: Spec-Driven Development (SDD)](#-filosofía-spec-driven-development-sdd)
2. [Ahorro de Tokens: Deterministic First, LLM Last](#-ahorro-de-tokens-deterministic-first-llm-last)
3. [El Equipo: 13 Agentes Especializados](#-el-equipo-13-agentes-especializados)
4. [Matriz de Quality Gates (G0 a G5)](#-matriz-de-quality-gates-g0-a-g5)
5. [Herramientas Deterministas y Guardrails Integrados](#-herramientas-deterministas-y-guardrails-integrados)
6. [Compatibilidad Multi-Harness](#-compatibilidad-multi-harness)
7. [Instalación Rápida con TUI CLI Interactivo](#-instalación-rápida-con-tui-cli-interactivo)
8. [Configuración de MCPs y Secretos (.env)](#-configuración-de-mcps-y-secretos-env)
9. [Estructura del Proyecto](#-estructura-del-proyecto)

---

## 🎯 Filosofía: Spec-Driven Development (SDD)

> La implementación parte de una especificación activa con aceptación verificable, ambigüedades resueltas antes de escribir código y contratos definidos cuando resulten aplicables.

SDD no exige OpenAPI para cambios que no afecten una API. `spec-writer` escribe requisitos y contratos; `software-architect` resuelve decisiones técnicas y ambigüedades Pre-G0; `planner-agent` convierte esa definición en tareas, rutas disjuntas y orden de reconciliación. `orchestrator` coordina su ejecución sin implementar código ni sustituir estas responsabilidades.

```text
Objetivo → Pre-G0 Discovery (contexto + preguntas) → Baseline
        → Spec + G0 → Plan de tareas → Aislamiento híbrido (worktree/disjoint)
        → Implementación + verify.js → Reconcile → G1–G4 → Revisión adversarial
        → G5 (+ G5.summary.md) → Post-run (feature-map + memory + learning-proposals)
```

### Protocolo Pre-G0 Discovery

Definido en [AGENTS.md](core/rules/AGENTS.md), [workflow.md](core/references/workflow.md) y [sdd-protocol](core/skills/sdd-protocol/SKILL.md):

- Antes de capturar el baseline o delegar escrituras (incluyendo `spec/`), `orchestrator` consulta el contexto existente del proyecto mediante `scripts/context.js --action=lookup` y pide a `software-architect` identificar ambigüedades críticas de producto, UX, contratos, persistencia o límites de confianza.
- **Regla de bloqueo:** ni `spec-writer` ni los implementadores reciben asignaciones de escritura hasta responder las preguntas críticas (o registrar valores por defecto aprobados por el usuario).
- **Vía rápida de baja ambigüedad:** si contratos, archivos y criterios de aceptación ya son explícitos, se registra `"no critical ambiguities"` y se continúa directamente con el baseline y G0.

### Baseline y alcance de la ejecución

- Captura los contenidos iniciales **antes de editar**, incluyendo archivos nuevos aún inexistentes.
- Funciona en carpetas con o sin Git, sin crear commits ni revertir trabajo del usuario.
- Permite extender archivos asignados sin sobrescribir las copias originales.
- Entrega `runId`, `directory`, `manifest` y `beforeDirectory`; estas rutas acompañan al handoff de revisión.
- Identifica archivos añadidos, modificados, eliminados y líneas actuales cambiadas.
- El alcance incluye los archivos de implementación y las entradas/dependencias relevantes para los checks. No constituye un sandbox ni descubre por sí solo todas las dependencias.

**La deuda previa se informa; los defectos nuevos o agravados bloquean.** Un fallo cuya procedencia no pueda demostrarse se mantiene como `BLOCKED`. No se descarta una regresión porque aparezca en un consumidor no editado.

Para comparar diagnósticos, ejecuta los checks `before` antes de modificar sus entradas y los checks `after` sobre el resultado. Si primero hay que preparar la especificación, puede cerrarse esa ejecución y comenzar la implementación con un nuevo baseline de la spec aprobada. Las extensiones de alcance invalidan evidencias antiguas.

### Contexto persistente: Feature Map y Memoria de Proyecto

Definido por [feature-map.schema.json](core/schemas/feature-map.schema.json) y [memory.schema.json](core/schemas/memory.schema.json) (`version: 1`), con plantillas de referencia [`feature-map.example.json`](core/templates/feature-map.example.json) y [`memory.example.json`](core/templates/memory.example.json):

- **`.sdd/feature-map.json`:** registra `features` del proyecto consumidor (`summary`, `owners`, `files`, `contracts`, `lastRunId`, `entrypoints`, `uiRoutes`, `uiFlows`, `dependencies`, `checks`, `status`).
- **`.sdd/memory.json`:** conserva `decisions`, `conventions`, `knownPitfalls` (deduplicados por `id` con contador `occurrences`) e historial de `runs`.
- **`scripts/context.js`:** CLI determinista sin dependencias externas con `--action=validate|lookup|update`, validación de rutas relativas con `safePath` y escritura atómica (`--file`, `--kind=feature-map|memory|all`, `--root`, `--feature`, `--input`, `--run`, `--strict=true|false`).

---

## 💡 Ahorro de Tokens: "Deterministic First, LLM Last"

Las herramientas locales resuelven comprobaciones mecánicas; los agentes interpretan requisitos, implementan y revisan semántica. Sus invocaciones y salidas siguen consumiendo contexto: no se presupone un porcentaje de ahorro ni un coste de tokens nulo.

### Carga progresiva

1. **Runtime core compacto:** [AGENTS.md](core/rules/AGENTS.md) contiene las invariantes compartidas.
2. **Agente breve:** cada archivo bajo `core/agents/` permanece debajo de 60 líneas con responsabilidad y límites, sin duplicar manuales completos.
3. **Skill de rol + `sdd-protocol`:** se cargan una vez por sesión.
4. **Referencias, contexto y stack:** se consultan únicamente cuando la decisión lo necesita (`core/references/`, `core/stacks/*/guidelines.md`, `.sdd/feature-map.json`, `.sdd/memory.json`).

[core/roles.json](core/roles.json) es la fuente canónica de capacidades. `scripts/sync.js` genera los adaptadores; no se mantienen cabeceras de permisos duplicadas manualmente.

### Reutilización de sesiones y aislamiento híbrido

`scripts/sessions.js` registra IDs reales por **ejecución + harness + sesión padre + rol + propietario** (y ruta opcional `--worktree`). Antes de cada delegación, el coordinador consulta el registro:

- Si existe un ID, reanuda esa sesión, también para nuevas tareas del mismo propietario.
- La reanudación utiliza el mecanismo nativo del harness, cuando está disponible.
- Las reparaciones conservan los propietarios y revisores originales.
- Los propietarios concurrentes usan slots distintos y aislamiento híbrido vía `scripts/workspace.js` (`--isolation=auto|worktree|disjoint`):
  - **Con Git (`auto` → `worktree`):** crea `git worktree` efímeros y desacoplados (`--detach`) por slot bajo `<run>/worktrees/<slot>` desde el `HEAD` del baseline sin tocar la rama actual ni crear commits, sincronizando el estado inicial `before/` cuando existen cambios previos.
  - **Sin Git (`auto` → `disjoint`):** exige propiedad estrictamente disjunta de archivos mediante `--action=check-disjoint`.
  - **Verificación y reconciliación:** antes de `G2`–`G4` unificados, `--action=verify-scope` valida que ningún slot haya tocado rutas fuera de su asignación y `--action=reconcile --order=<slot1,slot2,...>` aplica el merge en orden de dependencias (o reporta `CONFLICT` sin mutar el checkout principal si hay solapamiento o ediciones del usuario posteriores al baseline). `--action=cleanup` limpia únicamente worktrees SDD bajo `<run>/worktrees/`.
- Una sesión expirada solo se sustituye registrando el motivo (`--replace-reason=...`); el contexto se recarga entonces o si cambian las instrucciones.

El registro no lanza agentes ni garantiza la retención del contexto por el proveedor. El coordinador debe usar la herramienta nativa disponible. Los harnesses sin reanudación verificable lo declaran explícitamente. Los handoffs usan referencias y deltas, no copias completas del historial.

---

## 🤖 El Equipo: 13 Agentes Especializados

| Agente | Responsabilidad exclusiva | Capacidades canónicas |
| :--- | :--- | :--- |
| **`orchestrator`** | Coordina descubrimiento Pre-G0, alcance, propietarios, worktrees, sesiones, checks y reparaciones. | Lectura, delegación a roles definidos, shell de validación sujeto a permisos; sin edición directa. |
| **`software-architect`** | Decide arquitectura, límites, contratos, compatibilidad y preguntas Pre-G0. | Solo lectura; sin planificación operativa, shell, verify o delegación. |
| **`planner-agent`** | Descompone la spec en tareas, dependencias, archivos, propietarios, orden de reconciliación y evidencias. | Solo lectura; sin modificar requisitos ni arquitectura. |
| **`spec-writer`** | Escribe requisitos, aceptación y contratos aprobados. | Edición de rutas asignadas bajo `spec/`, `verify: true` acotado; `shell: false`, sin delegación. |
| **`backend-agent`** | Implementa backend y tests asociados. | Edición de archivos asignados, `verify: true` acotado; `shell: false`, sin delegación. |
| **`frontend-agent`** | Implementa UI, accesibilidad y tests asociados. | Edición de archivos asignados, `verify: true` acotado; `shell: false`, sin delegación. |
| **`database-agent`** | Implementa esquemas, migraciones y tests de compatibilidad. | Edición asignada, `verify: true` acotado; `shell: false`, sin delegación. |
| **`ai-engineer`** | Implementa modelos, prompts, RAG, agentes IA y activos de evaluación. | Edición de archivos asignados, `verify: true` acotado; `shell: false`, sin delegación ni autoaprobación. |
| **`automation-integration-agent`** | Implementa conectores API/MCP, webhooks y automatizaciones. | Edición asignada, `verify: true` acotado; `shell: false`, sin delegación ni efectos remotos. |
| **`security-agent`** | Audita límites de confianza y regresiones de seguridad. | Solo lectura; informa defectos, no los repara. |
| **`code-review-agent`** | Revisión **adversarial, estricta e independiente** del delta y sus evidencias. | Solo lectura; sin shell, verify, edición o delegación. |
| **`qa-agent`** | Diseña escenarios y verifica evidencias funcionales de aceptación. | Solo lectura; solicita ejecuciones al coordinador. |
| **`quality-gate-evaluator`** | Audita vigencia, alcance, atribución y suficiencia de G0–G5. | Solo lectura; sin autocertificación ni puntuaciones inventadas. |

### Fast-feedback acotado (`verify: true` y `scripts/verify.js`)

Los 6 roles de escritura poseen `"verify": true` en [core/roles.json](core/roles.json) manteniendo `"shell": false` y `"delegate": false`:

- **`scripts/verify.js`:** ejecuta únicamente checks ya declarados en `.sdd/checks.json` para `G0`–`G4` (nunca `G5`), valida que el `--slot` pertenezca a un writer registrado en `sessions.json` (y que `--worktree` coincida cuando se use aislamiento), escribe solo `<run>/evidence/verify.<slot>.json` (nunca `G*.after.json`) y devuelve diagnósticos compactos truncados a `--max-diagnostics` (`1..200`, por defecto `25`).
- **Fallback del coordinador:** en harnesses asesorados (Cursor, Windsurf, Antigravity) o donde el subagente tenga denegado Bash acotado, el writer devuelve los IDs de check propuestos y `orchestrator` ejecuta `scripts/verify.js` en un bucle rápido de hasta **3 reintentos máximo** antes de escalar o pasar a gates formales.
- Pasar `verify.js` nunca sustituye a `gate.js --phase=after` ni a las revisiones independientes.

El revisor adversarial intenta refutar los resultados con contraejemplos de límites, errores, concurrencia, autorización, consumidores y tests insuficientes. Cada hallazgo requiere severidad, `path:line`, evidencia, impacto y corrección mínima. **Ser estricto no significa inventar defectos, bloquear por gustos o exigir limpieza ajena al objetivo.**

Los implementadores proponen checks; el coordinador los ejecuta. Los resultados de conversación son Markdown compacto, normalmente hasta 150 palabras, salvo planes o múltiples defectos accionables. El JSON estricto se reserva a evidencias procesables por herramientas.

### IA y automatizaciones

`qa-agent` carga **`ai-evaluation`** para revisar datasets, rúbricas, repeticiones, tamaño muestral, confianza, calibración del juez LLM, calidad, coste y latencia. `security-agent` carga **`ai-security`** para prompt injection, mínimo privilegio de tools, exfiltración, aislamiento de tenants, PII y consentimiento en reuniones. Los implementadores pueden consultar estas skills sin adquirir permisos adicionales; el código compartido sigue asignándose al especialista correspondiente, sin solapar archivos.

**No se activa `ai-evaluation-agent`.** La evaluación permanece bajo QA. Su eventual promoción exige evidencia de al menos tres cambios IA con carga recurrente, una separación de responsabilidades aprobada, runner/suites reproducibles y aprobación explícita de una spec/ADR. Entonces deberán actualizarse registro de roles/sesiones, allowlists de review y release, adaptadores/permisos, despliegue y tests. Consulta los [criterios completos y el workflow IA](core/references/ai-workflow.md).

[`checks.ai.example.json`](core/templates/checks.ai.example.json) mantiene G0–G4 y añade revisiones QA/security a las obligatorias de código y gates. Sus comandos son **A IMPLEMENTAR por el consumidor**, no scripts existentes ni evidencia. El runner del consumidor puede gatear calidad/coste/latencia/seguridad mediante `exit-code`: runner ausente o resultado no cero implica `BLOCKED`, no un `FAIL` clasificado ni aprobación. No se introduce un formato de gate IA. Mocks no equivalen a evidencia real de un LLM; llamadas live y efectos remotos requieren permisos explícitos y presupuestos aplicados.

---

## 🛡️ Matriz de Quality Gates (G0 a G5)

Se conserva G0–G5 como interfaz conceptual. Todos sus resultados comparten el [contrato técnico v1](core/references/evidence-contract.md) y su [JSON Schema](core/schemas/gate-result.schema.json).

```text
[Pre-G0 + Spec] → [G0] → [Implementación / verify.js] → [Reconcile] → [G1: Estática] → [G2: Contratos]
                                                                                              │
[Post-Run] ← [G5: Release + G5.summary.md] ← [Revisión independiente] ← [G4: Tests/SAST] ← [G3: Integración / UI]
```

| Gate | Nombre | Evidencia exigida sobre el alcance | Entrada |
| :--- | :--- | :--- | :--- |
| **G0** | Spec Quality Gate | Comprobaciones de la spec activa y aceptación verificable. | [g0-spec-lint.sh](scripts/gates/g0-spec-lint.sh) |
| **G1** | Agent / Static Gate | Checks estáticos configurados; sin diagnósticos nuevos o agravados. | [g1-static-check.sh](scripts/gates/g1-static-check.sh) |
| **G2** | Contract Gate | Contratos y consumidores afectados; pruebas configuradas según el cambio. | [g2-contract-test.sh](scripts/gates/g2-contract-test.sh) |
| **G3** | Integration & UI Gate | Flujos de integración y rutas/flujos UI relevantes para la aceptación (`ui-check.js` cuando aplique). | [g3-integration-test.sh](scripts/gates/g3-integration-test.sh) |
| **G4** | Test, Coverage & Security Gate | Tests actuales, seguridad diferencial (`semgrep.yaml` / `semgrep.strict.yaml`) y cobertura del delta. | [g4-test-and-security.sh](scripts/gates/g4-test-and-security.sh) |
| **G5** | Release Gate | G0–G4 vigentes, aprobaciones independientes y emisión de `evidence/G5.summary.md`. | [g5-metrics-summary.sh](scripts/gates/g5-metrics-summary.sh) |

### Contrato común, `G5.summary.md` y bucle Post-G5

Cada resultado incluye identidad de ejecución, gate, fase, estado, fechas, hash de configuración, archivos/hashes del alcance, rutas del baseline, comandos, códigos de salida, duración, logs, hallazgos, deuda previa y lagunas.

Estados: **`PASS`**, **`FAIL`**, **`BLOCKED`** y **`NOT_APPLICABLE`**. Este último requiere una justificación explícita revisada contra la aceptación.

- Una herramienta ausente, un reporte incompleto o evidencia obsoleta nunca equivale a aprobación.
- Los diagnósticos estructurados se comparan con su captura inicial por identidad, contexto y severidad, conservando duplicados.
- Un check que solo aporta exit code puede acreditar éxito; su fallo requiere diagnóstico antes de atribuirse a deuda previa.
- La cobertura usa líneas actuales cambiadas, no la cobertura global histórica. Sin líneas ejecutables cambiadas se informa `null`, no 100 % ficticio.
- Sonar ejecuta un análisis fresco y compara snapshots completos de issues. Un Quality Gate global rojo por deuda histórica no rechaza por sí solo la tarea. Cobertura, hotspots y duplicación requieren checks separados cuando formen parte de la aceptación.
- **G5 y `G5.summary.md`:** G5 consume evidencia real (`code-review-agent`, `quality-gate-evaluator` y roles extra configurados) y genera `<run>/evidence/G5.summary.md` con tabla de gates, revisiones, métricas de cobertura G4 y bloqueos, manteniendo `G5.after.json` estrictamente conforme al schema v1.
- **Post-G5 (`scripts/post-run.js`):** únicamente cuando `G5.after.json` tiene `status: "PASS"` y `decision: "RELEASE_APPROVED"`, actualiza `.sdd/feature-map.json` y `.sdd/memory.json` en el proyecto consumidor (nunca sobre el repo fuente `universal-sdd-agents`), limpia worktrees temporales (`--cleanup-worktrees=true|false`) y analiza hallazgos de `evidence/review.*.json` más ciclos de reparación (`>= 2`) para emitir `<run>/evidence/learning-proposals.json`.

Las evidencias son locales, no firmas del proveedor: el coordinador registra respuestas auténticas de revisores. Los hashes detectan obsolescencia/cambios, no sustituyen una frontera de seguridad contra quien pueda reescribir todos los artefactos.

---

## 🛠️ Herramientas Deterministas y Guardrails Integrados

1. **Baseline universal (`scripts/baseline.js`):** captura copias iniciales inmutables sin dependencia de Git y calcula deltas por línea (`--files`, `--run`, `--delta`).
2. **Contexto del proyecto (`scripts/context.js`):** `--action=validate|lookup|update` sobre `.sdd/feature-map.json` y `.sdd/memory.json`.
3. **Aislamiento híbrido (`scripts/workspace.js`):** `--action=resolve-mode|check-disjoint|create|verify-scope|reconcile|cleanup` con `--isolation=auto|worktree|disjoint` integrado con `scripts/sessions.js` (`--worktree`).
4. **Fast-feedback acotado (`scripts/verify.js`):** ejecuta checks de `.sdd/checks.json` por `--slot` (y `--worktree`) escribiendo solo `evidence/verify.<slot>.json`.
5. **Runner UI / Playwright (`scripts/ui-check.js`):** ejecutable desde G3 o `verify.js`, con plantilla [`checks.ui.example.json`](core/templates/checks.ui.example.json). Soporta `--base-url` (`http://`/`https://`), `--mode=verify|reproduce`, `--feature-map`, `--feature`, `--suite`, `--out`, `--timeout-ms` y `--headless`; captura `console.error`, `pageerror`, HTTP `>= 500` / `4xx` inesperados, fallos de aserción, screenshots y trazas en `<run>/evidence/`, emitiendo JSON compatible con `scripts/check.js --kind=diagnostics` (`contextFingerprint`). Si Playwright no está instalado en el consumidor, reporta `toolStatus: "BLOCKED"` sin descargar navegadores automáticamente.
6. **Ejecutor de gates (`scripts/gate.js`):** argv sin shell implícito, timeout, logs, comparación de evidencias y generación de `G5.summary.md`.
7. **Guardrails SAST y por stack (`tools/`):**
   - [`tools/semgrep.yaml`](tools/semgrep.yaml): **14 reglas bloqueantes estándar** (secretos hardcodeados, `eval`/`exec`/`new Function`, `dangerouslySetInnerHTML`, `shell: true`/`shell=True`, concatenación/interpolación SQL, `@ts-ignore`, `@ts-nocheck`, `eslint-disable`, `biome-ignore`, `.only`/`.skip`/`@pytest.mark.skip`/`t.Skip`/`@Disabled`, `# type: ignore`, `# noqa`, `//nolint`, `@SuppressWarnings("all")`).
   - [`tools/semgrep.strict.yaml`](tools/semgrep.strict.yaml): **4 reglas opt-in estrictas** (`strict-no-react-use-effect`, `strict-no-unsafe-ts-cast`, `strict-no-narrative-step-comment`, `strict-no-empty-catch`).
   - Presets y plantillas por stack en `tools/guardrails/`: [TypeScript](tools/guardrails/typescript/checks.typescript.example.json) (`biome.guardrails.json`, `tsconfig.strict.json`), [Python](tools/guardrails/python/checks.python.example.json) (`ruff.guardrails.toml`, `mypy.strict.ini`), [Go](tools/guardrails/go/checks.go.example.json) (`golangci.guardrails.yml`) y [Java](tools/guardrails/java/checks.java.example.json) (`checkstyle.guardrails.xml`), referenciados desde `core/stacks/*/guidelines.md`.
8. **Spectral, Prism, Schemathesis, LCOV y SonarQube:** `scripts/check.js` normaliza Semgrep/Spectral/diagnostics/LCOV frescos; `scripts/sonar-check.js` espera el compute task de SonarQube y verifica snapshots sin reintentos silenciosos ni descargas automáticas.
9. **Post-run (`scripts/post-run.js`) y Evals (`scripts/eval.js`):**
   - **Nivel 1 (`npm run eval:deterministic` / `node scripts/eval.js --mode=deterministic`):** verificación offline de **$0** integrada también en `npm test`; audita consistencia cruzada entre `AGENTS.md`, `roles.json`, `core/agents/*.md` (`< 60` líneas), `core/skills/*/SKILL.md`, rutas `.sdd/`, schemas/plantillas y paridad exacta con `adapters/`.
   - **Nivel 2 (`node scripts/eval.js --mode=live`):** opt-in bajo demanda contra escenarios dorados (`evals/scenarios/*.json`) y fixtures (`evals/fixtures/`), con `--scenario`, `--repetitions`, `--max-cost-usd`, `--max-tokens`, `--runner`, `--baseline-report` y reporte comparativo `eval-report.json`.
10. **Pruebas del protocolo (`npm test`):** ejecuta toda la suite `tests/*.test.js` (incluyendo Level 1 deterministic evals).

Las herramientas externas deben estar instaladas y versionadas por el proyecto. El runner no las descarga automáticamente. Consulta [uso de herramientas](core/references/tooling.md) para productores, comandos y límites de integración.

---

## 🌐 Compatibilidad Multi-Harness

| Harness | Adaptador | Restricciones y límites |
| :--- | :--- | :--- |
| **OpenCode** | Agentes nativos, modos y `permission` generados. | Lectores deniegan edit/bash/task; writers (`verify: true`) permiten solo `node .sdd/scripts/verify.js *` bajo `bash` y deniegan el resto; coordinador delega roles definidos y pide permiso de shell. |
| **Claude Code** | `.claude/agents`, allowlists `tools` y `disallowedTools`. | Lectores sin edición/shell/Agent; writers permiten `Bash(node .sdd/scripts/verify.js:*)` omitiendo `Bash` general de `tools` y `disallowedTools`; coordinador mediante `--agent orchestrator`. Rutas dinámicas son procedimentales. |
| **Cursor** | Reglas SDD en `.cursor/rules`, skills y `capabilities.json`. | Sin bloqueo nativo por rol ni reanudación garantizada. `verify.js` es procedimental con fallback del coordinador (máx. 3 reintentos). |
| **Windsurf** | Reglas SDD en `.windsurf/rules`, skills y `capabilities.json`. | Restricciones procedimentales y fallback del coordinador para `verify.js`; verificar capacidades del runtime instalado. |
| **Antigravity** | Prompts, herramientas anunciadas (`verify` acotado para writers) y `capabilities.json`. | Las listas anunciadas no son una frontera de permisos verificada; `verify.js` usa fallback del coordinador si no hay ejecución en subagente. |

Detalles y limitaciones en [harness-support.md](core/references/harness-support.md). Las restricciones del harness no convierten comandos de shell aprobados en operaciones de solo lectura. Las sesiones simultáneas utilizan `scripts/workspace.js` (`worktree` en Git o `disjoint` sin Git).

---

## ⚡ Instalación Rápida con TUI CLI Interactivo

El repositorio incluye un **TUI CLI Interactivo (`sdd`)** con navegación por flechas, selección múltiple, spinners y diagnóstico del entorno. El asistente te guía paso a paso para desplegar el equipo de agentes, elegir stack, perfil de guardrails (`standard` o `strict`), plantilla inicial `.sdd/checks.json` y configurar SonarQube de forma opcional.

Requisito del runtime: **Node.js >=22**. Compatible con macOS, Linux y Windows; el aprovisionamiento de herramientas externas depende del sistema y de los permisos disponibles.

### 1. Clonar y preparar el repositorio

```bash
git clone git@github.com:kevinjulio93/universal-sdd-agents.git
cd universal-sdd-agents
npm install
npm test
npm link # Habilita el comando sdd para ejecutarlo desde tus proyectos
```

### 2. Ejecutar el Asistente Interactivo

```bash
# Desde la carpeta del proyecto donde quieres instalar el flujo:
sdd

# O ejecutar únicamente el diagnóstico del entorno:
sdd --doctor
```

**El TUI te guiará paso a paso con selección interactiva.** Este es un ejemplo resumido del recorrido de instalación completa:

```text
┌   🚀 UNIVERSAL SPEC-DRIVEN DEVELOPMENT (SDD) - TUI CLI
│
◇  ¿Qué deseas hacer hoy?
│  ● 🚀 Instalación Completa del Flujo SDD (Recomendado)
│  ○ 🤖 Desplegar o Actualizar solo Agentes y Adaptadores IA
│  ○ 📊 Configurar / Iniciar SonarQube (opcional)
│  ○ 🩺 Diagnóstico del Entorno (Doctor)
│
◇  ¿Dónde deseas aplicar la configuración?
│  ● 📁 Proyecto Actual (/ruta/al/proyecto)
│  ○ 🌍 Global en tu sistema (~/.sdd/global)
│
◇  Selecciona los Harnesses de IA que deseas aprovisionar:
│  ◼ ✨ Todos los Harnesses (Ecosistema Completo)
│  ◻ Google Antigravity / Cursor IDE / Claude Code / Windsurf / OpenCode
│
◇  Selecciona el Stack o Lenguaje principal de este entorno:
│  ● TypeScript / Node.js  ○ Python  ○ Go  ○ Java / Spring Boot  ○ Agnóstico / Políglota
│
◇  Selecciona el perfil de Guardrails (SAST y reglas de arquitectura):
│  ● 🛡️ Standard (tools/semgrep.yaml — 14 reglas bloqueantes + presets del stack)
│  ○ 🔒 Strict (tools/semgrep.yaml + tools/semgrep.strict.yaml + reglas estrictas)
│
◇  ¿Generar plantilla inicial .sdd/checks.json para el stack seleccionado? (modo Proyecto, si no existe)
│
◇  Configuración opcional de SonarQube (Docker local, remoto o continuar sin SonarQube)
└
```

El TUI, el instalador shell y el comando directo utilizan **el mismo mecanismo de compilación y despliegue**. Instalan los 13 roles, sus skills, esquemas, scripts y guardrails; no ejecutan gates, no generan aprobaciones y no autorizan llamadas a proveedores ni efectos remotos.

### 🌍 Diferencia entre Modo Global y Modo Proyecto

- **Modo Proyecto:** instala los recursos en `./.sdd/` y los adaptadores en las carpetas nativas del proyecto. Puede generar una plantilla inicial `.sdd/checks.json` según el `--stack` y `--preset` elegidos si aún no existe (sin sobrescribir configuraciones existentes).
- **Modo Global:** instala los recursos compartidos en `~/.sdd/global/` y los adaptadores en las ubicaciones de usuario correspondientes. Su descubrimiento depende del harness; puede requerir importar reglas o integrar configuración explícitamente.
- **Protección de personalizaciones:** `install-manifest.json` identifica los archivos gestionados. Un archivo generado modificado por el usuario provoca un conflicto explícito, no una sobrescritura silenciosa.

> [!TIP]
> **Adición incremental de harnesses:** vuelve a ejecutar `sdd`, elige el mismo alcance y selecciona el nuevo harness. El instalador añade sus adaptadores y conserva las configuraciones existentes; si encuentra personalizaciones incompatibles, solicita resolver el conflicto.

### Notas de integración por herramienta

Después del despliegue, revisa el resumen del asistente y **recarga o reinicia tu herramienta de IA cuando sea necesario** para que descubra los nuevos agentes, reglas y skills. Los detalles dependen del harness:

- **OpenCode:** requiere reiniciar tras instalar o actualizar su configuración. Si ya existe configuración del usuario, el instalador entrega un fragmento `sdd.config.json` para integrarlo explícitamente.
- **Claude Code:** si ya existe `CLAUDE.md`, se conserva y se entrega `.claude/SDD.md` para incluirlo explícitamente. El coordinador nativo se selecciona mediante `claude --agent orchestrator`.
- **Cursor, Windsurf y Antigravity:** comprueba el descubrimiento de reglas y skills en la versión instalada, especialmente en modo global. Sus límites están descritos en la [compatibilidad por harness](core/references/harness-support.md).

En instalaciones anteriores, revisa y desactiva el agente obsoleto `software-architect-orchestrator`. El instalador no elimina automáticamente agentes o personalizaciones existentes.

### Instalación directa opcional

Si prefieres automatizar el despliegue sin navegar por el asistente, ejecuta desde el repositorio de Universal SDD Agents:

```bash
# Todos los adaptadores en un proyecto existente con preset y plantilla de stack:
node scripts/deploy.js --target=/ruta/al/proyecto --harnesses=all --preset=standard --stack=typescript

# Equivalente vía wrapper shell:
bash scripts/install.sh --target="/ruta/al/proyecto" --harnesses=all --global=false --preset=strict --stack=python

# Instalación a nivel de usuario:
node scripts/deploy.js --global=true --harnesses=all
```

Puedes sustituir `all` por una lista separada por comas de `antigravity`, `cursor`, `claude`, `windsurf` u `opencode`. `--preset` acepta `standard` o `strict`; `--stack` acepta `typescript`, `python`, `go`, `java` o `agnostic`. `npm run sync` regenera `adapters/` sin instalar.

### 3. Iniciar una ejecución SDD

Tras instalar, prepara `.sdd/checks.json` (o usa la plantilla generada por el instalador; para apps web con Playwright consulta [checks.ui.example.json](core/templates/checks.ui.example.json)):

```bash
# 1. Consultar contexto previo (si existe) y capturar baseline
node .sdd/scripts/context.js --action=lookup --root=/ruta/al/proyecto
node .sdd/scripts/baseline.js --files=src/example.ts,tests/example.test.ts

# 2. En trabajo paralelo, aislar slots (worktree en Git o disjoint sin Git)
node .sdd/scripts/workspace.js --action=create --run=/ruta/sdd-run-... --harness=opencode --parent=parent-id --role=frontend-agent --slot=ui --files=src/example.ts --isolation=auto

# 3. Capturar before, ejecutar fast-feedback con verify.js y reconciliar
node .sdd/scripts/gate.js --gate=G1 --phase=before --run=/ruta/sdd-run-... --config=.sdd/checks.json
node .sdd/scripts/verify.js --run=/ruta/sdd-run-... --slot=ui --config=.sdd/checks.json --gates=G1 --worktree=/ruta/sdd-run-.../worktrees/ui
node .sdd/scripts/workspace.js --action=reconcile --run=/ruta/sdd-run-... --order=ui

# 4. Ejecutar gates unificados G0–G4, registrar revisiones, cerrar G5 y post-run
node .sdd/scripts/gate.js --gate=G1 --phase=after --run=/ruta/sdd-run-... --config=.sdd/checks.json
node .sdd/scripts/review.js --run=/ruta/sdd-run-... --input=/ruta/reviewer-response.json
node .sdd/scripts/gate.js --gate=G5 --run=/ruta/sdd-run-... --config=.sdd/checks.json
node .sdd/scripts/post-run.js --run=/ruta/sdd-run-... --input=/ruta/post-run.json
```

Para IA usa [checks.ai.example.json](core/templates/checks.ai.example.json) y la [referencia IA](core/references/ai-workflow.md). Consulta el [procedimiento completo](core/references/tooling.md) para sesiones, UI checks, cobertura y revisión. Los wrappers shell aceptan los mismos argumentos nombrados; ya no admiten porcentajes posicionales de aprobación.

---

## 🔐 Configuración de MCPs y Secretos (.env)

[mcp_config.template.json](mcp/mcp_config.template.json) conserva placeholders para Context7, n8n y otros servidores. La sincronización genera **plantillas**, no expande credenciales a archivos de adaptadores. Configura los MCP con el formato nativo y los permisos adecuados de cada harness; no se instala una configuración MCP universal suponiendo equivalencia de esquemas.

Variables relevantes:

- `CONTEXT7_MCP_URL`, `N8N_MCP_URL`, `N8N_MCP_TOKEN`.
- `GOOGLE_DRIVE_MCP_URL`, `CANVA_MCP_URL`, `UVX_BIN`, `NPX_BIN`.
- `SONAR_HOST_URL`, `SONAR_TOKEN` para `sonar-check.js`.

Los comandos de validación consumen variables del proceso; no cargan automáticamente `.env`. El token de Sonar no se escribe en `sonar-project.properties`. No incluyas secretos en argumentos de checks, porque sus comandos forman parte de las evidencias.

---

## 📂 Estructura del Proyecto

```text
universal-sdd-agents/
├── core/
│   ├── roles.json                  # Capacidades canónicas de los 13 roles (incl. verify)
│   ├── agents/                     # Prompts breves (< 60 líneas) por responsabilidad
│   ├── rules/AGENTS.md             # Runtime core compartido (incl. Pre-G0 Discovery)
│   ├── skills/                     # Protocolo, skills de rol y catálogos opcionales
│   ├── references/                 # Workflow, herramientas, evidencias y límites
│   ├── schemas/                    # gate-result, feature-map y memory JSON Schemas
│   ├── templates/                  # checks, checks.ai, checks.ui, feature-map, memory
│   └── stacks/                     # Directivas y guardrails por stack (TS/Py/Go/Java)
├── adapters/
│   ├── opencode/                   # Agentes + permisos (verify acotado) + opencode.json
│   ├── claude-code/                # Agentes nativos + tools/disallowedTools
│   ├── antigravity/
│   ├── cursor/
│   └── windsurf/
├── scripts/
│   ├── sync.js                     # Compilación determinista de adaptadores desde core/
│   ├── deploy.js                   # Despliegue con preset/stack e install-manifest.json
│   ├── install.sh                  # Wrapper shell para deploy.js
│   ├── baseline.js                 # Copias iniciales y delta, sin Git
│   ├── context.js                  # validate/lookup/update de feature-map y memory
│   ├── sessions.js                 # Registro/lookup de sesiones (+ --worktree)
│   ├── workspace.js                # Aislamiento híbrido (worktree/disjoint), reconcile y cleanup
│   ├── verify.js                   # Fast-feedback acotado para writers/fallback
│   ├── ui-check.js                 # Runner genérico Playwright (verify/reproduce)
│   ├── gate.js                     # Ejecución común G0–G5 (+ G5.summary.md)
│   ├── check.js                    # Normalizador Semgrep, Spectral, diagnostics y LCOV
│   ├── sonar-check.js              # Snapshot fresco de issues SonarQube
│   ├── review.js                   # Registro de respuestas independientes
│   ├── post-run.js                 # Cierre post-G5 PASS: contexto, cleanup y learning-proposals
│   ├── eval.js                     # Evaluaciones deterministic ($0) y live (escenarios)
│   ├── lib/                        # Validación, integridad, safePath y comparación
│   └── gates/                      # Wrappers G0–G5 y auxiliar Sonar/Prism
├── evals/
│   ├── scenarios/                  # Escenarios dorados (Level 2 live evals)
│   └── fixtures/                   # Repositorios fixture para evaluaciones
├── spec/                           # Especificaciones modulares de evolución (00–04)
├── tools/
│   ├── semgrep.yaml                # 14 reglas SAST y anti-supresión estándar
│   ├── semgrep.strict.yaml         # 4 reglas opt-in estrictas
│   ├── guardrails/                 # Presets y checks por stack (typescript/python/go/java)
│   ├── spectral.yaml
│   ├── sonar-project.properties
│   └── docker-compose.sonarqube.yml
├── tests/                          # Suite node:test del protocolo, tooling y evals
├── bin/sdd.js                      # TUI interactivo de instalación y doctor
├── mcp/mcp_config.template.json
├── .env.example
└── README.md
```

Cada ejecución conserva temporalmente `baseline.json`, `before/`, `sessions.json`, `workspaces.json` y `evidence/` fuera del código del proyecto. Sus rutas acompañan al revisor. No existe un bloqueo global de sesiones ni un estado de entrega que impida comenzar otra ejecución.

---

## 📄 Licencia

Distribuido bajo la licencia MIT. Eres libre de usar, modificar y desplegar este ecosistema en tus proyectos.
