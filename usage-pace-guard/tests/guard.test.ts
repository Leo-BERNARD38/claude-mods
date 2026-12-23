// Les calculs du garde-fou, seuls.
import { expect, test } from 'claude-code/testing'

import {
  DAY,
  HOUR,
  MIN,
  config,
  denial,
  forgotRelay,
  grantFrom,
  parseArgs,
  parseDuration,
  relay,
  relayed,
  report,
  reminder,
  sessionMessages,
  status,
} from '../hooks/guard'

const NOW = Date.parse('2026-11-01T13:00:00Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()
const cfg = config({})
/** Session et Semaine, avec le temps restant avant chaque reset. */
const limits = (session: number, week: number, weekLeft = 3 * DAY, sessionLeft = 2 * HOUR) => [
  { kind: 'five_hour', percentUsed: session, resetsAt: at(sessionLeft) },
  { kind: 'seven_day', percentUsed: week, resetsAt: at(weekLeft) },
]

test('réglages par défaut : marge 14 points, plafond 100, arrêt Session 80, reprise auto', async () => {
  expect(cfg).toEqual({ weekMargin: 14, weekCap: 100, sessionStop: 80, resume: true })
  // les anciens réglages (seuil / seuil_arret) ne comptent plus
  expect(config({ seuil: 80, seuil_arret: 90 })).toEqual(cfg)
  expect(config({ semaine_marge: 0, session_arret: 70, reprise_auto: false }).sessionStop).toBe(70)
})

test('dimanche, Semaine à 97 % à 5 h du reset : un agent continue jusqu’à 100 %', async () => {
  const s = status(limits(10, 97, 5 * HOUR), cfg, NOW, 'agent')
  expect(s.worst?.stopAt).toBe(100)
  expect(s.level).toBe('warn')
  expect(denial('Bash', s, cfg, NOW)).toBe(null)
  expect(status(limits(10, 100, 5 * HOUR), cfg, NOW, 'agent').level).toBe('stop')
})

test('lundi, Semaine à 30 % après 1 jour : un agent s’arrête, et repart quand le temps a rattrapé', async () => {
  // 1 jour écoulé ≈ 14 % → permis 28 %
  const s = status(limits(10, 30, 6 * DAY), cfg, NOW, 'agent')
  expect(Math.round(s.worst!.stopAt)).toBe(28)
  expect(s.level).toBe('stop')
  expect(denial('Bash', s, cfg, NOW)).toContain('Pause : quota Semaine à 30 %')
  // reprise quand temps écoulé + 14 - 5 dépasse 30 % : à 21 % de la semaine, soit 1,47 jour
  expect(Math.round((s.resumeAt! - (NOW - DAY)) / HOUR)).toBe(Math.round(0.21 * 7 * 24))
})

test('beaucoup de quota pour peu de jours : de la marge, l’outil quotas dit d’accélérer', async () => {
  const text = report(limits(10, 40, 2 * DAY), cfg, NOW, 'agent')
  expect(text).toContain('- Semaine : 40 % utilisé, permis maintenant 85 %')
  expect(text).toContain('tu peux accélérer')
  expect(text).toContain('≈ 30 %/jour')
})

test('Session 5 h : rappel à 75 %, arrêt des agents à 80 %', async () => {
  expect(status(limits(70, 10), cfg, NOW, 'agent').level).toBe('ok')
  expect(status(limits(76, 10), cfg, NOW, 'agent').level).toBe('warn')
  const s = status(limits(82, 10), cfg, NOW, 'agent')
  expect(s.level).toBe('stop')
  expect(s.resumeAt).toBe(NOW + 2 * HOUR + 2 * MIN)
  expect(denial('Write', s, cfg, NOW)).toBe(null)
  expect(denial('mcp__usage-pace-guard__quotas', s, cfg, NOW)).toBe(null)
})

test('ta session n’est jamais bloquée : rappel seulement', async () => {
  const s = status(limits(95, 99, 5 * DAY), cfg, NOW, 'you')
  expect(s.level).toBe('warn')
  expect(denial('Bash', s, cfg, NOW)).toBe(null)
  expect(reminder(s, 'you')).toContain("rien n'est bloqué")
})

test('dépassement autorisé sans plafond : rien ne bloque jusqu’à l’échéance', async () => {
  const grant = { until: NOW + HOUR }
  expect(status(limits(95, 100), cfg, NOW, 'agent', grant).level).toBe('ok')
  const text = report(limits(95, 10), cfg, NOW, 'agent', { grant })
  expect(text).toContain('Session : 95 % utilisé, arrêt levé')
  expect(text).toContain('Dépassement autorisé jusqu')
  // une autorisation échue ne compte plus
  expect(status(limits(95, 10), cfg, NOW, 'agent', { until: NOW - MIN }).level).toBe('stop')
})

test('dépassement avec plafond Semaine 90 % : la Session est levée, l’arrêt tombe à 90 %', async () => {
  const grant = { until: NOW + DAY, week: 90 }
  expect(status(limits(95, 80), cfg, NOW, 'agent', grant).level).toBe('ok')
  expect(status(limits(95, 86), cfg, NOW, 'agent', grant).level).toBe('warn')
  const s = status(limits(95, 91, 3 * DAY), cfg, NOW, 'agent', grant)
  expect(s.level).toBe('stop')
  expect(denial('Bash', s, cfg, NOW)).toContain('permis maintenant 90 % (plafond fixé par la personne)')
  // pas de relance avant la fin de l'autorisation, ni après le reset
  expect(s.resumeAt! >= grant.until && s.resumeAt! <= NOW + 3 * DAY + 2 * MIN).toBe(true)
})

test('un plafond plus bas que le rythme freine aussi', async () => {
  const s = status(limits(10, 50, 2 * DAY), cfg, NOW, 'agent', { until: NOW + DAY, week: 50 })
  expect(s.level).toBe('stop')
  expect(s.resumeAt).toBe(NOW + DAY)
})

test('autorisation : jusqu’au reset de la fenêtre qui bloque ou qui est plafonnée, une durée, ou off', async () => {
  const from = (request: object, session = 10, week = 60) =>
    grantFrom(request, limits(session, week, 6 * DAY), cfg, NOW)
  expect(from({}, 85, 10)).toEqual({ grant: { until: NOW + 2 * HOUR } })
  expect(from({})).toEqual({ grant: { until: NOW + 6 * DAY } })
  expect(from({ semaine: 90 }, 85, 10)).toEqual({ grant: { until: NOW + 6 * DAY, week: 90 } })
  expect(from({ duree: '1j', semaine: '90 %', autorisation: ' vas-y\n à fond ' })).toEqual({
    grant: { until: NOW + DAY, week: 90, quote: 'vas-y à fond' },
  })
  expect(grantFrom({}, [], cfg, NOW)).toEqual({ grant: { until: NOW + 5 * HOUR } })
  // 14:00 à Paris : minuit est dans 10 h
  for (const duree of ["aujourd'hui", 'Aujourd’hui'])
    expect(from({ duree })).toEqual({ grant: { until: NOW + 10 * HOUR } })
  expect(from({ duree: 'off' })).toEqual({ off: true })
  for (const bad of [{ duree: 'demain' }, { semaine: 150 }, { semaine: 'beaucoup' }, { duree: at(-HOUR) }])
    expect('error' in from(bad)).toBe(true)
})

test('/debloquer 1j 90% : durée et plafonds', async () => {
  expect(parseArgs('')).toEqual({ duree: '' })
  expect(parseArgs('2h')).toEqual({ duree: '2h' })
  expect(parseArgs('1j 90%')).toEqual({ duree: '1j', semaine: 90 })
  expect(parseArgs('semaine 90 % session 95% 1h30')).toEqual({ duree: '1h30', semaine: 90, session: 95 })
  expect(parseArgs('off')).toEqual({ duree: 'off' })
})

test('la ligne à transmettre redonne exactement la même autorisation, heure de fin comprise', async () => {
  const grant = { until: NOW + DAY, week: 90, quote: 'vas-y "à fond" {vraiment}' }
  const request = relayed(`Bonjour.\n${relay(grant)}\nPuis fais {ça}.`)!
  expect(grantFrom(request, [], cfg, NOW + 3 * HOUR)).toEqual({ grant })
  // la dernière ligne l'emporte ; sans accord cité ou illisible, rien
  expect(relayed(`${relay({ until: NOW })} ${relay({ until: NOW, week: 80 })}`)?.semaine).toBe(80)
  expect(relayed('tu peux dépasser')).toBeUndefined()
  expect(relayed('[usage-pace] Autorisation de la personne : {"duree":"1j"}')).toBeUndefined()
  expect(relayed('[usage-pace] Autorisation de la personne : {oups')).toBeUndefined()
})

test('lancer une session sans transmettre l’autorisation est repéré', async () => {
  const create = { tool: 'mcp__claude-code-remote__create_session', prompt: 'fais ça' }
  expect(forgotRelay(create)).toBe(true)
  expect(forgotRelay({ ...create, prompt: relay({ until: NOW }) } as never)).toBe(false)
  expect(forgotRelay({ tool: 'Bash' })).toBe(false)
  expect(forgotRelay({ tool: 'Agent' })).toBe(false)
})

test('notifications : seuls les messages d’autres sessions Claude peuvent porter l’accord', async () => {
  const from = (origin: string) => ({ notifications: [{ origin, content: 'x' }] })
  expect(sessionMessages(from('mcp_send_message'))).toEqual(['x'])
  expect(sessionMessages(from('github'))).toEqual([])
  expect(sessionMessages('texte')).toEqual([])
  expect(sessionMessages(undefined)).toEqual([])
})

test('durées lisibles', async () => {
  expect(parseDuration('2h')).toBe(2 * HOUR)
  expect(parseDuration('1h30')).toBe(90 * MIN)
  expect(parseDuration('45min')).toBe(45 * MIN)
  expect(parseDuration('30')).toBe(30 * MIN)
  expect(parseDuration('1j')).toBe(DAY)
  expect(parseDuration('n’importe')).toBe(null)
})
