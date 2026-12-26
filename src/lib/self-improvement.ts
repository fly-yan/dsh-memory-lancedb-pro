import type { DshToolDefinition } from '../types/dsh-host.js'
import type { ResolvedSettings } from './config.js'
/**
 * P3-3 Self-improvement governance tools, ported from upstream tools.ts:
 *   self_improvement_log           — append a learning/error entry to .learnings
 *   self_improvement_review        — governance backlog snapshot
 *   self_improvement_extract_skill — scaffold a SKILL.md from a learning entry
 *
 * Files live under `<workspace>/.learnings/` in the same Markdown shape the
 * upstream helpers read and write.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import {
  appendSelfImprovementEntry,
  countSelfImprovementEntries,
  ensureSelfImprovementLearningFiles,
} from '../../vendor/upstream/self-improvement-files.js'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Resolve the workspace directory for a tool call (working-directory service → session header → cwd). */
export function resolveWorkspaceDir(service: any, agent?: any): string {
  try {
    const wd = typeof service.ctx?.get === 'function' ? service.ctx.get('workingDirectory') : service.ctx?.workingDirectory
    const dir = wd && typeof wd.get === 'function' && agent?.session ? wd.get(agent.session) : undefined
    if (typeof dir === 'string' && dir.trim() !== '') return dir
  } catch {
    /* fall through */
  }
  const headerCwd = agent?.session?.header?.cwd
  if (typeof headerCwd === 'string' && headerCwd.trim() !== '') return headerCwd
  return process.cwd()
}

const SOURCE = 'memory-lancedb-pro/self_improvement_log'

export function buildSelfImprovementTools({ service, settings }: { service: any; settings: ResolvedSettings }): DshToolDefinition[] {
  const maxEntries = settings.selfImprovement?.maxEntries || 500
  const toWorkspace = (exec: any): string => resolveWorkspaceDir(service, exec?.agent)

  return [
    {
      name: 'self_improvement_log',
      description:
        'Log a structured learning or error entry into the workspace .learnings/LEARNINGS.md or ERRORS.md for later governance and skill extraction. Use after a non-obvious mistake, a corrected assumption, or a reusable best practice.',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['learning', 'error'], description: 'learning or error entry.' },
          summary: { type: 'string', description: 'One-line summary.' },
          details: { type: 'string', description: 'Detailed context or error output.' },
          suggestedAction: { type: 'string', description: 'Concrete action to prevent recurrence.' },
          category: { type: 'string', description: 'Learning category: correction / best_practice / knowledge_gap.' },
          area: { type: 'string', description: 'Area: frontend / backend / infra / tests / docs / config or custom.' },
          priority: { type: 'string', enum: ['low', 'medium', 'high', 'critical'], description: 'Priority.' },
        },
        required: ['type', 'summary'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
      timeoutMs: 30000,
      async execute(args: any, exec?: any) {
        try {
          const type = args?.type === 'error' ? 'error' : 'learning'
          const summary = String(args?.summary ?? '').trim()
          if (summary === '') return { ok: false, error: 'summary must not be empty' }
          const workspaceDir = toWorkspace(exec)
          const result = await appendSelfImprovementEntry({
            baseDir: workspaceDir,
            type,
            summary,
            details: typeof args?.details === 'string' ? args.details : '',
            suggestedAction: typeof args?.suggestedAction === 'string' ? args.suggestedAction : '',
            category: typeof args?.category === 'string' ? args.category : 'best_practice',
            area: typeof args?.area === 'string' ? args.area : 'config',
            priority: typeof args?.priority === 'string' ? args.priority : 'medium',
            source: SOURCE,
            maxEntries,
          })
          const fileName = type === 'learning' ? 'LEARNINGS.md' : 'ERRORS.md'
          return {
            ok: true,
            id: result.id,
            file: `.learnings/${fileName}`,
            filePath: result.filePath,
            skipped: result.skipped === true,
            entryCount: result.entryCount,
            maxEntries: result.maxEntries,
          }
        } catch (error) {
          return { ok: false, error: errorMessage(error) }
        }
      },
    },
    {
      name: 'self_improvement_review',
      description:
        'Summarize the self-improvement governance backlog from the workspace .learnings files: total, pending, high/critical and promoted counts plus per-file usage against the entry limit.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
      timeoutMs: 30000,
      async execute(_args: any, exec?: any) {
        try {
          const workspaceDir = toWorkspace(exec)
          await ensureSelfImprovementLearningFiles(workspaceDir)
          const learningsDir = path.join(workspaceDir, '.learnings')
          const stats: { pending: number; high: number; promoted: number; total: number; files: Record<string, { entries: number; maxEntries: number; atLimit: boolean }> } = { pending: 0, high: 0, promoted: 0, total: 0, files: {} }
          for (const fileName of ['LEARNINGS.md', 'ERRORS.md']) {
            const content = await readFile(path.join(learningsDir, fileName), 'utf8').catch(() => '')
            const entries = countSelfImprovementEntries(content)
            stats.files[fileName] = { entries, maxEntries, atLimit: entries >= maxEntries }
            stats.total += entries
            stats.pending += (content.match(/\*\*Status\*\*:\s*pending/gi) || []).length
            stats.high += (content.match(/\*\*Priority\*\*:\s*(high|critical)/gi) || []).length
            stats.promoted += (content.match(/\*\*Status\*\*:\s*promoted(_to_skill)?/gi) || []).length
          }
          return {
            ok: true,
            stats,
            text: [
              `Self-Improvement Governance Snapshot: total ${stats.total}, pending ${stats.pending}, high/critical ${stats.high}, promoted ${stats.promoted}.`,
              `LEARNINGS.md: ${stats.files['LEARNINGS.md'].entries}/${maxEntries}; ERRORS.md: ${stats.files['ERRORS.md'].entries}/${maxEntries}.`,
            ].join('\n'),
          }
        } catch (error) {
          return { ok: false, error: errorMessage(error) }
        }
      },
    },
    {
      name: 'self_improvement_extract_skill',
      description:
        'Create a SKILL.md scaffold from a learning/error entry (LRN-YYYYMMDD-001 style) and mark that source entry as promoted_to_skill. The scaffold contains TODO placeholders for the workflow steps.',
      parameters: {
        type: 'object',
        properties: {
          learningId: { type: 'string', description: 'Learning ID like LRN-YYYYMMDD-001.' },
          skillName: { type: 'string', description: 'Skill folder name: lowercase letters, digits, hyphens.' },
          sourceFile: { type: 'string', enum: ['LEARNINGS.md', 'ERRORS.md'], description: 'Which .learnings file holds the entry (default LEARNINGS.md).' },
          outputDir: { type: 'string', description: 'Relative output dir under the workspace (default skills).' },
        },
        required: ['learningId', 'skillName'],
        additionalProperties: false,
      },
      output: { schema: { type: 'object', additionalProperties: true }, render: renderJson },
      timeoutMs: 30000,
      async execute(args: any, exec?: any) {
        try {
          const learningId = String(args?.learningId ?? '').trim()
          const skillName = String(args?.skillName ?? '').trim()
          const sourceFile = args?.sourceFile === 'ERRORS.md' ? 'ERRORS.md' : 'LEARNINGS.md'
          const outputDir = typeof args?.outputDir === 'string' ? args.outputDir : 'skills'
          if (!/^(LRN|ERR)-\d{8}-\d{3}$/.test(learningId)) {
            return { ok: false, error: 'invalid learningId format; expected LRN-YYYYMMDD-001 or ERR-YYYYMMDD-001' }
          }
          if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(skillName)) {
            return { ok: false, error: 'invalid skillName; use lowercase letters, digits and hyphens only' }
          }
          const workspaceDir = toWorkspace(exec)
          await ensureSelfImprovementLearningFiles(workspaceDir)
          const learningsPath = path.join(workspaceDir, '.learnings', sourceFile)
          const learningBody = await readFile(learningsPath, 'utf8')
          // No `m` flag here: with multiline `$` would also match at the end of
          // the header line, truncating every entry to its title.
          const entryRegex = new RegExp(`## \\[${escapeRegExp(learningId)}\\][\\s\\S]*?(?=\\n## \\[|$)`)
          const match = learningBody.match(entryRegex)
          if (!match) return { ok: false, error: `learning entry ${learningId} not found in .learnings/${sourceFile}` }

          const summaryMatch = match[0].match(/### Summary[ \t]*\r?\n([\s\S]*?)(?:\r?\n\s*###|$)/m)
          const summary = (summaryMatch?.[1] ?? 'Summarize the source learning here.').trim()
          const safeOutputDir = outputDir
            .replace(/\\/g, '/')
            .split('/')
            .filter((segment: string) => segment && segment !== '.' && segment !== '..')
            .join('/')
          const skillDir = path.join(workspaceDir, safeOutputDir || 'skills', skillName)
          await mkdir(skillDir, { recursive: true })
          const skillPath = path.join(skillDir, 'SKILL.md')
          const skillTitle = skillName
            .split('-')
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' ')
          const skillContent = [
            '---',
            `name: ${skillName}`,
            `description: "Extracted from learning ${learningId}. Replace with a concise description."`,
            '---',
            '',
            `# ${skillTitle}`,
            '',
            '## Why',
            summary,
            '',
            '## When To Use',
            '- [TODO] Define trigger conditions',
            '',
            '## Steps',
            '1. [TODO] Add repeatable workflow steps',
            '2. [TODO] Add verification steps',
            '',
            '## Source Learning',
            `- Learning ID: ${learningId}`,
            `- Source File: .learnings/${sourceFile}`,
            '',
          ].join('\n')
          await writeFile(skillPath, skillContent, 'utf8')

          const promotedMarker = '**Status**: promoted_to_skill'
          const skillPathMarker = `- Skill-Path: ${safeOutputDir || 'skills'}/${skillName}`
          let updatedEntry = match[0]
          updatedEntry = updatedEntry.includes('**Status**:')
            ? updatedEntry.replace(/\*\*Status\*\*:\s*.+/m, promotedMarker)
            : `${updatedEntry.trimEnd()}\n${promotedMarker}\n`
          if (!updatedEntry.includes('Skill-Path:')) {
            updatedEntry = `${updatedEntry.trimEnd()}\n${skillPathMarker}\n`
          }
          await writeFile(learningsPath, learningBody.replace(match[0], updatedEntry), 'utf8')
          return {
            ok: true,
            learningId,
            skillPath: `${safeOutputDir || 'skills'}/${skillName}/SKILL.md`,
            absolutePath: skillPath,
          }
        } catch (error) {
          return { ok: false, error: errorMessage(error) }
        }
      },
    },
  ]
}

function boundedJsonText(value: unknown): string {
  let text
  try {
    text = JSON.stringify(value, null, 2)
  } catch {
    text = String(value)
  }
  if (text === undefined) text = String(value)
  return text.length > 12000 ? `${text.slice(0, 12000)}…\n(truncated)` : text
}

function renderJson(_args: unknown, value: unknown) {
  return [{ type: 'text', text: boundedJsonText(value) }]
}
