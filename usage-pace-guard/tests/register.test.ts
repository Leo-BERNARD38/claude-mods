// De bout en bout : le mod chargé par le moteur, ses hooks branchés sur de faux évènements.
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { DAY, HOUR, MIN, UNLOCK_TOOL, relay } from '../hooks/guard'

const NOW = Date.parse('2026-11-01T13:00:00Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()
const HIGH = [
  { kind: 'five_hour', percentUsed: 85, resetsAt: at(1 * HOUR) },
  { kind: 'seven_day', percentUsed: 40, resetsAt: at(3 * DAY) },
]
const SUSPENSION = '/home/toi/.usage-pace/garde-fou.json'

/** Ce que ReadNotifications rend, tel qu'observé dans une session cloud. */
let inbox: unknown = {}
/** Ce que Claude Code répondrait, avec un disque en mémoire. */
function engine(on: On, env: Record<string, string> = {}, register = true) {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  const files: Record<string, string> = {}
  const submitted: string[] = []
  on('env.get', (_$, e) => ({ value: e.name === 'HOME' ? '/home/toi' : env[e.name] }) as never)
  on('fs.read', (_$, e) => {
    if (!(e.path in files)) throw new Error('ENOENT')
    return { value: files[e.path] } as never
  })
  on('fs.write', (_$, e) => ((files[e.path] = e.text), { value: undefined }) as never)
  if (register) {
    on('command.register', () => ({ value: undefined }) as never)
    on('tool.register', () => ({ value: { tool: 'mcp__usage-pace-guard__quotas' } }) as never)
  }
  on('session.start', () => ({ cwd: '/projet' }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('session.usage', () => ({ value: { startedAt: NOW, rateLimits: HIGH, context: {} } }) as never)
  on('tool.call', (_$, e) => ({ result: e.tool === 'ReadNotifications' ? inbox : {} }) as never)
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('prompt.submit', (_$, e) => (submitted.push(e.text), { text: e.text }))
  return { clock, files, submitted }
}

const turn = (id: string) =>
  ({ answer: 'pause', durationMs: 1000, isAborted: false, turnId: id, reason: 'answer' }) as never
const prompt = (kind: string, text = 'go') => ({ text, wait: false, origin: { kind } }) as never
const debloquer = (args: string) =>
  ({
    command: 'debloquer',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  }) as never

test('ta session, Session à 85 % : rien n’est refusé, un rappel ; ton sous-agent, lui, s’arrête', async ($, on) => {
  const state = engine(on)
  await $.session.start({ cwd: '/projet', surface: 'terminal', isInteractive: true } as never)
  await $.prompt.submit(prompt('composer'))
  const bash = await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  expect(bash.deny).toBeUndefined()
  expect(String(bash.context?.[0])).toContain("rien n'est bloqué")
  const sub = await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'a1' } as never)
  expect(String(sub.deny)).toContain('Pause : quota Session à 85 %')
  // et ta session ne se met pas en pause pour autant : aucune relance automatique
  const { submitted } = state
  await $.turn.complete(turn('t1'))
  await state.clock.advance(2 * HOUR)
  expect(submitted.length).toBe(1)
})

test('agent lancé par une tâche planifiée : arrêt, pause, relance après le reset', async ($, on) => {
  const { clock, submitted } = engine(on)
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.prompt.submit(prompt('scheduled-trigger'))
  const bash = await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  expect(String(bash.deny)).toContain('Pause : quota Session à 85 %')
  const quotas = await $.tool.call({ tool: 'mcp__usage-pace-guard__quotas' } as never)
  expect(String(quotas.result)).toContain('Mode : agent')
  await $.turn.complete(turn('t1'))
  expect(submitted.length).toBe(1)
  await clock.advance(1 * HOUR + 3 * MIN)
  expect(submitted.length).toBe(2)
  expect(submitted[1]).toContain('Reprends la tâche en cours')
})

test('USAGE_PACE_AGENT=1 : agent même quand le message vient du SDK', async ($, on) => {
  engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.prompt.submit(prompt('sdk'))
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).deny).toBeDefined()
})

test('/debloquer : lève l’arrêt tout de suite, relance la tâche en pause ; off le réactive', async ($, on) => {
  const { clock, files, submitted } = engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await $.turn.complete(turn('t1'))

  const r = await $.command.run(debloquer(''))
  expect(r.text).toContain('Dépassement autorisé jusqu')
  expect(JSON.parse(files[SUSPENSION]!).until).toBe(NOW + HOUR)
  await clock.advance(1100)
  expect(submitted.at(-1)).toContain('Reprends la tâche en cours')
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).deny).toBeUndefined()
  const quotas = await $.tool.call({ tool: 'mcp__usage-pace-guard__quotas' } as never)
  expect(String(quotas.result)).toContain('Dépassement autorisé jusqu')

  expect((await $.command.run(debloquer('off'))).text).toBe('Garde-fou réactivé.')
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).deny).toBeDefined()
})

test('/debloquer lancé dans une autre session : l’agent en pause reprend sans attendre le reset', async ($, on) => {
  const { clock, files, submitted } = engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await $.turn.complete(turn('t1'))
  const before = submitted.length

  files[SUSPENSION] = JSON.stringify({ until: NOW + 2 * HOUR })
  await clock.advance(31_000)
  expect(submitted.length).toBe(before + 1)
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).deny).toBeUndefined()
})

test('le démarrage va au bout : /debloquer et les outils quotas et debloquer sont enregistrés', async ($, on) => {
  const names: string[] = []
  engine(on, {}, false)
  on('command.register', (_$, e) => (names.push(`/${e.name}`), { value: { command: e.name } }) as never)
  on('tool.register', (_$, e) => (names.push(e.name), { value: { tool: e.name } }) as never)
  await $.session.start({ cwd: '/projet', surface: 'terminal', isInteractive: true } as never)
  expect(names.sort()).toEqual(['/debloquer', 'debloquer', 'quotas'])
})

test('un enregistrement refusé n’emporte pas le reste du démarrage', async ($, on) => {
  const { clock, files, submitted } = engine(on, { USAGE_PACE_AGENT: '1' }, false)
  on('command.register', () => {
    throw new Error('non')
  })
  on('tool.register', (_$, e) => ({ value: { tool: e.name } }) as never)
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await $.turn.complete(turn('t1'))
  const before = submitted.length
  // la surveillance du déblocage tourne quand même
  files[SUSPENSION] = JSON.stringify({ until: NOW + 2 * HOUR })
  await clock.advance(31_000)
  expect(submitted.length).toBe(before + 1)
})

test('à l’arrêt, les outils de reprise restent permis : rappel, skill, recherche', async ($, on) => {
  engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  for (const tool of ['mcp__claude-code-remote__send_later', 'ScheduleWakeup', 'Skill', 'Grep', 'ToolSearch'])
    expect((await $.tool.call({ tool } as never)).deny).toBeUndefined()
  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  expect(String(bash.deny)).toContain('/debloquer')
  expect(String(bash.deny)).toContain(SUSPENSION)
})

test('cloud (USAGE_PACE_AGENT=1) : la personne demande, l’agent débloque avec l’outil', async ($, on) => {
  const { files } = engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.prompt.submit(prompt('sdk'))
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await $.turn.complete(turn('t1'))
  await $.prompt.submit(prompt('sdk'))
  const r = await $.tool.call({ tool: 'mcp__usage-pace-guard__debloquer', duree: '2h' } as never)
  expect(String(r.result)).toContain('Dépassement autorisé jusqu')
  expect(JSON.parse(files[SUSPENSION]!).until).toBe(NOW + 2 * HOUR)
  // la personne est là : pas de relance automatique, l'agent continue dans ce tour
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).deny).toBeUndefined()
})

test('skill debloquer sans outil : la demande écrite dans le fichier est convertie en heure', async ($, on) => {
  const { clock, files } = engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.prompt.submit(prompt('bridge'))
  const w = await $.tool.call({
    tool: 'Write',
    file_path: SUSPENSION,
    content: '{"demande":"reset"}',
  } as never)
  expect(w.deny).toBeUndefined()
  files[SUSPENSION] = '{"demande":"reset"}'
  await clock.advance(6000)
  await $.tool.call({ tool: 'Read', file_path: '/projet/x' } as never)
  expect(JSON.parse(files[SUSPENSION]!).until).toBe(NOW + HOUR)
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).deny).toBeUndefined()
})

test('sans accord cité, un agent (tâche planifiée, sous-agent) ne se débloque pas', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.prompt.submit(prompt('scheduled-trigger'))
  const tool = await $.tool.call({ tool: UNLOCK_TOOL, autorisation: ' ' } as never)
  expect(String(tool.deny)).toContain('Déblocage refusé')
  for (const content of ['{}', '{"demande":"reset","autorisation":""}']) {
    const write = await $.tool.call({ tool: 'Write', file_path: SUSPENSION, content } as never)
    expect(String(write.deny)).toContain('Déblocage refusé')
  }
  await $.prompt.submit(prompt('composer'))
  const sub = await $.tool.call({ tool: UNLOCK_TOOL, agentId: 'a1' } as never)
  expect(String(sub.deny)).toContain('Déblocage refusé')
})

test('mode projet : l’accord passe du coordinateur au thread, sans que la personne y aille', async ($, on) => {
  const { files } = engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  // le coordinateur reçoit la consigne, relayée par l'app
  await $.prompt.submit(prompt('projects-relay'))
  const granted = await $.tool.call({
    tool: UNLOCK_TOOL,
    duree: '1j',
    semaine: 90,
    autorisation: 'tu peux aller à 90 % aujourd’hui',
  } as never)
  const line = String(granted.result).split('\n').at(-1)!
  expect(line).toContain('[usage-pace] Autorisation de la personne : {')
  // il lance un thread en oubliant la ligne : on la lui redonne
  const spawn = { tool: 'mcp__claude-code-remote__create_session', prompt: 'fais ça' }
  expect(String((await $.tool.call(spawn as never)).context?.at(-1))).toContain(line)

  // le thread, sur sa machine : bloqué, puis débloqué par la ligne reçue, sans décision du modèle
  await $.command.run(debloquer('off'))
  await $.prompt.submit(prompt('coordinator'))
  const bash = { tool: 'Bash', command: 'ls' } as never
  expect(String((await $.tool.call(bash)).deny)).toContain(UNLOCK_TOOL)
  await $.prompt.submit(prompt('coordinator', `Continue.\n${line}`))
  expect((await $.tool.call(bash)).deny).toBeUndefined()
  expect(JSON.parse(files[SUSPENSION]!)).toEqual({
    until: NOW + DAY,
    week: 90,
    quote: 'tu peux aller à 90 % aujourd’hui',
    setAt: NOW,
  })
})

test('un thread en pause que le coordinateur débloque continue dans son tour, sans relance en double', async ($, on) => {
  const { clock, submitted } = engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
  await $.turn.complete(turn('t1'))
  await $.prompt.submit(prompt('peer'))
  const before = submitted.length
  await $.tool.call({ tool: UNLOCK_TOOL, autorisation: 'vas-y' } as never)
  await clock.advance(3 * HOUR)
  expect(submitted.length).toBe(before)
})

test('/debloquer 1j 30% alors que la Semaine est à 40 % : le plafond tient, et c’est dit', async ($, on) => {
  engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  expect((await $.command.run(debloquer('1j 30%'))).text).toContain('déjà à 40 %')
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)).deny).toBeDefined()
})

test('thread cloud déjà lancé et en pause : le message du coordinateur, lu en notification, le débloque', async ($, on) => {
  const { clock, files, submitted } = engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  const bash = { tool: 'Bash', command: 'ls' } as never
  await $.tool.call(bash)
  await $.turn.complete(turn('t1'))
  await $.prompt.submit(prompt('task-notification'))
  const before = submitted.length
  const line = relay({ until: NOW + DAY, week: 90, quote: 'allez à 90 %' })

  // la même ligne dans un commentaire GitHub ne compte pas
  inbox = { notifications: [{ origin: 'github', content: line }] }
  await $.tool.call({ tool: 'ReadNotifications' } as never)
  expect((await $.tool.call(bash)).deny).toBeDefined()

  inbox = {
    notifications: [
      { origin: 'mcp_send_message', content: `<cross-session-message>\n${line}\n</cross-session-message>` },
    ],
  }
  const read = await $.tool.call({ tool: 'ReadNotifications' } as never)
  inbox = {}
  expect(String(read.context?.at(-1))).toContain('traitée par le garde-fou lui-même')
  expect((await $.tool.call(bash)).deny).toBeUndefined()
  expect(JSON.parse(files[SUSPENSION]!).week).toBe(90)
  // il continue dans ce tour : pas de relance en double
  await clock.advance(3 * HOUR)
  expect(submitted.length).toBe(before)
})

test('une ligne expirée ou venue d’une tâche planifiée ne débloque rien', async ($, on) => {
  engine(on, { USAGE_PACE_AGENT: '1' })
  await $.session.start({ cwd: '/projet', surface: null, isInteractive: false } as never)
  const bash = { tool: 'Bash', command: 'ls' } as never
  await $.prompt.submit(prompt('coordinator', relay({ until: NOW - HOUR, quote: 'hier' })))
  expect((await $.tool.call(bash)).deny).toBeDefined()
  await $.prompt.submit(prompt('scheduled-trigger', relay({ until: NOW + HOUR, quote: 'vas-y' })))
  expect((await $.tool.call(bash)).deny).toBeDefined()
})
