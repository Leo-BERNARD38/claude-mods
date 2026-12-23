// Le garde-fou : les calculs, sans effet de bord (testés seuls).
//
// Semaine : le quota permis suit le temps. Permis = % de temps écoulé + marge (14 points ≈ 1 jour),
//   plafonné à 100. Beaucoup de quota pour peu de jours : le permis est loin devant, Claude accélère.
//   Peu de quota pour beaucoup de jours : il bute sur le permis, et attend que le temps le rattrape.
// Session 5 h : les agents s'arrêtent à 80 %, pour te laisser 20 %.
// Le rappel « ralentis » arrive 5 points avant l'arrêt.
// Une session où c'est toi qui travailles n'est jamais bloquée : le rappel, au plus.
// Une autorisation de la personne (Grant) lève l'arrêt pour un temps ; les % qu'elle donne sont alors les
//   seuls plafonds. Elle se transmet d'un coordinateur à ses threads (relay).
import type { UsageLimit } from '../types'

export type Config = {
  /** Semaine : avance permise sur le temps écoulé, en points */
  weekMargin: number
  /** Semaine : jamais au-delà */
  weekCap: number
  /** Session 5 h : arrêt des agents */
  sessionStop: number
  /** relancer la tâche toute seule quand le quota le permet de nouveau */
  resume: boolean
}

/** agent : rappel puis arrêt ; you : c'est toi qui travailles, rappel seulement. */
export type Mode = 'agent' | 'you'
export type Level = 'ok' | 'warn' | 'stop'

/** L'accord de la personne pour dépasser : tout est levé jusqu'à `until`, sauf les plafonds donnés. */
export type Grant = {
  /** ms epoch */
  until: number
  /** plafond Semaine, en % */
  week?: number
  /** plafond Session, en % */
  session?: number
  /** la phrase de la personne */
  quote?: string
}

/** Ce que reçoit l'outil debloquer (ou le fichier écrit par le skill, ou /debloquer). */
export type GrantRequest = { duree?: unknown; semaine?: unknown; session?: unknown; autorisation?: unknown }

export type Window = {
  label: string
  used: number
  warnAt: number
  stopAt: number
  resetAt?: number
  /** % de temps écoulé dans la fenêtre */
  elapsed?: number
  /** quand la fenêtre repasse sous le rappel (ms epoch) */
  okAt?: number
  /** l'arrêt est levé par une autorisation sans plafond pour cette fenêtre */
  lifted?: boolean
}

export type Status = {
  level: Level
  /** la fenêtre la plus proche de son arrêt (ou la plus au-delà) */
  worst?: Window
  /** à l'arrêt : quand reprendre (ms epoch) */
  resumeAt?: number
  /** l'autorisation en cours */
  grant?: Grant
}

export const UNLOCK_TOOL = 'mcp__usage-pace-guard__debloquer'
export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR

const WINDOWS: Record<string, { label: string; length: number }> = {
  five_hour: { label: 'Session', length: 5 * HOUR },
  seven_day: { label: 'Semaine', length: 7 * DAY },
}
/** Le rappel arrive ce nombre de points avant l'arrêt. */
export const WARN_BEFORE = 5
/** Le rappel revient tous les N appels d'outils. */
export const REMIND_EVERY = 15
/** Laisser au serveur le temps de rouvrir la fenêtre avant de relancer. */
const RESUME_MARGIN = 2 * MIN
/**
 * Ce qui reste permis à l'arrêt : de quoi noter où on en est, relire, préparer la reprise (rappels,
 * réveils, tâches programmées), charger le skill debloquer, et demander l'accord de dépasser (à la
 * personne ou au coordinateur).
 */
const ALLOWED_WHEN_STOPPED = new Set([
  'Write',
  'Edit',
  'Read',
  'Grep',
  'Glob',
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'Skill',
  'ToolSearch',
  'ScheduleWakeup',
  'CronCreate',
  'CronList',
  'CronDelete',
  'ReadNotifications',
  'AskUserQuestion',
  'WrapUp',
  'SendMessage',
  'ListAgents',
  'mcp__claude-code-remote__send_message',
  'mcp__claude-code-remote__send_later',
  'mcp__claude-code-remote__list_triggers',
  'mcp__claude-code-remote__get_trigger',
  'mcp__claude-code-remote__delete_trigger',
])

export function config(options: Readonly<Record<string, unknown>>): Config {
  const num = (v: unknown, d: number, min: number) => (typeof v === 'number' && v >= min && v <= 100 ? v : d)
  return {
    weekMargin: num(options.semaine_marge, 14, 0),
    weekCap: num(options.semaine_plafond, 100, 1),
    sessionStop: num(options.session_arret, 80, 1),
    resume: options.reprise_auto !== false,
  }
}

const active = (grant: Grant | undefined, now: number) => (grant && grant.until > now ? grant : undefined)

/** Chaque fenêtre avec son % réel, son seuil de rappel et d'arrêt maintenant. */
export function windows(limits: UsageLimit[], cfg: Config, now: number, granted?: Grant): Window[] {
  const grant = active(granted, now)
  return limits.flatMap(l => {
    const w = WINDOWS[l.kind]
    if (!w) return []
    const reset = l.resetsAt ? Date.parse(l.resetsAt) : NaN
    const resetAt = Number.isNaN(reset) ? undefined : reset
    // une fenêtre dont le reset est passé est repartie de zéro
    const used = resetAt !== undefined && resetAt <= now ? 0 : l.percentUsed
    const start = resetAt !== undefined ? resetAt - w.length : undefined
    const elapsed =
      start !== undefined ? Math.min(100, Math.max(0, ((now - start) / w.length) * 100)) : undefined

    let stopAt: number
    let okAt = resetAt !== undefined ? resetAt + RESUME_MARGIN : undefined
    if (l.kind === 'seven_day') {
      stopAt = Math.min(cfg.weekCap, (elapsed ?? 100) + cfg.weekMargin)
      // le permis monte avec le temps : on repasse sous le rappel quand temps + marge - 5 dépasse le %
      const need = used - cfg.weekMargin + WARN_BEFORE
      if (start !== undefined && used < cfg.weekCap - WARN_BEFORE) okAt = start + (need / 100) * w.length
    } else {
      stopAt = cfg.sessionStop
    }
    let lifted = false
    if (grant) {
      const cap = l.kind === 'seven_day' ? grant.week : grant.session
      lifted = cap === undefined
      stopAt = cap ?? 100
      // au plafond donné : rien ne repart avant la fin de l'autorisation, ou le reset
      if (okAt !== undefined && resetAt !== undefined)
        okAt = Math.min(resetAt + RESUME_MARGIN, Math.max(okAt, grant.until))
    }
    const warnAt = Math.max(0, stopAt - WARN_BEFORE)
    return [{ label: w.label, used, warnAt, stopAt, resetAt, elapsed, okAt, lifted }]
  })
}

export function status(limits: UsageLimit[], cfg: Config, now: number, mode: Mode, granted?: Grant): Status {
  const grant = active(granted, now)
  const list = windows(limits, cfg, now, grant).filter(w => !w.lifted)
  const worst = list.reduce<Window | undefined>(
    (a, w) => (!a || w.used - w.stopAt > a.used - a.stopAt ? w : a),
    undefined,
  )
  const stopped = list.filter(w => w.used >= w.stopAt)
  if (stopped.length && mode === 'agent') {
    const resumeAt = Math.max(...stopped.map(w => w.okAt ?? now))
    return { level: 'stop', worst, resumeAt, grant }
  }
  const level = list.some(w => w.used >= w.warnAt) ? 'warn' : 'ok'
  return { level, worst, grant }
}

const pct = (n: number) => `${Math.round(n)} %`

/** 45s, 12min, 2h05, 3j4h */
export function duration(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / MIN))
  const d = Math.floor(minutes / 1440)
  const h = Math.floor((minutes % 1440) / 60)
  const m = minutes % 60
  if (d) return `${d}j${h}h`
  if (h) return `${h}h${String(m).padStart(2, '0')}`
  return `${m}min`
}

/** « dim. 18:00 », à l'heure de Paris. */
export function clock(ms: number): string {
  return new Date(ms).toLocaleString('fr-FR', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Paris',
  })
}

const when = (at: number, now: number) => `${clock(at)} (dans ${duration(at - now)})`

/** Ce que Claude lit après un résultat d'outil, au-dessus du rappel. */
export function reminder(s: Status, mode: Mode): string {
  const w = s.worst!
  const head = `[usage-pace] Quota ${w.label} à ${pct(w.used)} (permis maintenant : ${pct(w.stopAt)}).`
  if (mode === 'you')
    return (
      `${head} Tu travailles avec la personne : rien n'est bloqué. Évite les lots de sous-agents ` +
      `et les étapes lourdes sans le lui dire.`
    )
  return (
    `${head} Ralentis : pas de nouveau lot de sous-agents ni d'étape lourde, tiens ton fichier ` +
    `d'avancement à jour. À ${pct(w.stopAt)}, les outils s'arrêtent.`
  )
}

/** Le refus d'un outil à l'arrêt, ou null s'il reste permis. */
export function denial(tool: string, s: Status, cfg: Config, now: number, file?: string): string | null {
  if (s.level !== 'stop' || ALLOWED_WHEN_STOPPED.has(tool) || tool.startsWith('mcp__usage-pace-guard__'))
    return null
  const w = s.worst!
  const resume = s.resumeAt
    ? cfg.resume
      ? ` Reprise automatique prévue ${when(s.resumeAt, now)}.`
      : ` Le quota le permet de nouveau ${when(s.resumeAt, now)}.`
    : ''
  const wake = s.resumeAt
    ? ` Avant de finir, programme ta reprise vers ${clock(s.resumeAt)} si un outil de rappel existe ` +
      `(send_later, ScheduleWakeup) : une session cloud peut dormir et manquer la relance.`
    : ''
  const cap = s.grant ? ' (plafond fixé par la personne)' : ''
  return (
    `[usage-pace] Pause : quota ${w.label} à ${pct(w.used)}, permis maintenant ${pct(w.stopAt)}${cap}. ` +
    `1) La personne a ${s.grant ? 'relevé ce plafond' : 'autorisé à dépasser'}, dans un message ou dans tes ` +
    `consignes (même relayées par ton coordinateur) ? Appelle toi-même ${UNLOCK_TOOL}, en citant sa phrase ` +
    `dans autorisation, puis continue. ` +
    `2) Sinon, ne te débloque pas : si tu as un coordinateur, demande-lui si la personne l'a autorisé. ` +
    `Note l'avancement dans un fichier (Write/Edit restent permis), puis termine ta réponse par un court ` +
    `point d'étape.${resume}${wake} ` +
    `La personne peut aussi lancer /debloquer ou /usage-pace-guard:debloquer` +
    `${file ? ` (sans l'outil : skill debloquer, fichier ${file})` : ''}.`
  )
}

export const REFUSED_UNLOCK =
  `[usage-pace] Déblocage refusé : il manque l'accord de la personne. Si elle a autorisé à dépasser (dans un ` +
  `message, ou dans tes consignes relayées par ton coordinateur), rappelle l'outil avec sa phrase dans ` +
  `autorisation. Sinon, demande-lui : ne te débloque pas de toi-même.`

const RELAY_MARK = '[usage-pace] Autorisation de la personne : '

/** L'autorisation en cours, en une ligne qu'une autre session reçoit et que son garde-fou applique seul. */
export function relay(grant: Grant): string {
  const args = {
    duree: new Date(grant.until).toISOString(),
    ...(grant.week !== undefined ? { semaine: grant.week } : {}),
    ...(grant.session !== undefined ? { session: grant.session } : {}),
    autorisation: grant.quote ?? 'la personne a débloqué le garde-fou elle-même',
  }
  return `${RELAY_MARK}${JSON.stringify(args)}`
}

/** L'autorisation portée par un message (la dernière, s'il y en a plusieurs), écrite par relay. */
export function relayed(text: string): GrantRequest | undefined {
  const at = text.lastIndexOf(RELAY_MARK)
  if (at < 0) return undefined
  const json = text.slice(at + RELAY_MARK.length)
  // la phrase citée peut contenir une accolade : on s'arrête à la première qui ferme un JSON valide
  for (let end = json.indexOf('}'); end >= 0; end = json.indexOf('}', end + 1)) {
    try {
      const request = JSON.parse(json.slice(0, end + 1)) as GrantRequest
      return typeof request.autorisation === 'string' && request.autorisation.trim() ? request : undefined
    } catch {
      // accolade à l'intérieur de la phrase
    }
  }
  return undefined
}

/** Les messages d'autres sessions Claude dans un résultat de ReadNotifications (jamais GitHub, Slack…). */
export function sessionMessages(result: unknown): string[] {
  const list = (result as { notifications?: unknown } | undefined)?.notifications
  if (!Array.isArray(list)) return []
  return (list as { origin?: unknown; content?: unknown }[]).flatMap(n =>
    n.origin === 'mcp_send_message' && typeof n.content === 'string' ? [n.content] : [],
  )
}

/** Pour un coordinateur : ses threads ont leur propre machine, donc leur propre garde-fou. */
export const relayAdvice = (grant: Grant) =>
  `Si tu lances ou coordonnes d'autres sessions (threads), elles ont leur propre garde-fou, qui ` +
  `applique seul la ligne suivante dès qu'il la reçoit. Recopie-la telle quelle dans leurs consignes, et ` +
  `envoie-la à celles déjà lancées :\n${relay(grant)}`

/** Cet appel lance une session sur une autre machine, sans lui transmettre l'autorisation. */
export function forgotRelay(call: { tool: string }): boolean {
  const spawns =
    /(?:create|start|spawn|launch)_(?:\w+_)?(?:session|thread|worker)$/i.test(call.tool) ||
    (call.tool === 'Agent' && (call as { isolation?: unknown }).isolation === 'remote')
  return spawns && !JSON.stringify(call).includes(RELAY_MARK)
}

export const RESUME_PROMPT =
  `[usage-pace] Le quota le permet de nouveau. Reprends la tâche en cours là où tu t'étais arrêté : ` +
  `relis d'abord ton fichier d'avancement s'il existe, puis continue.`

/** « Dépassement autorisé jusqu'à mar. 23:00, plafond Semaine 90 % (« vas-y à fond aujourd'hui ») » */
export function describe(grant: Grant): string {
  const caps = [
    ...(grant.week !== undefined ? [`Semaine ${pct(grant.week)}`] : []),
    ...(grant.session !== undefined ? [`Session ${pct(grant.session)}`] : []),
  ]
  return (
    `Dépassement autorisé jusqu'à ${clock(grant.until)}, ` +
    `${caps.length ? `plafond ${caps.join(', ')}` : 'sans plafond'}${grant.quote ? ` (« ${grant.quote} »)` : ''}`
  )
}

/** La réponse de l'outil quotas : de quoi décider seul d'accélérer ou de ralentir. */
export function report(
  limits: UsageLimit[],
  cfg: Config,
  now: number,
  mode: Mode,
  extra: { paused?: number; grant?: Grant } = {},
): string {
  const grant = active(extra.grant, now)
  const list = windows(limits, cfg, now, grant)
  if (!list.length)
    return (
      'Pas encore de mesure des limites : le mod les reçoit avec les réponses du modèle, il lui en faut une ' +
      'complète après son chargement (souvent 2 tours dans une session neuve, en mode projet ou Cowork). ' +
      'Finis ce tour, puis rappelle quotas au suivant. Toujours rien après 2 tours : pas d’abonnement Pro/Max, ' +
      'ou cette surface ne transmet pas les limites.'
    )
  const lines = list.map(w => {
    const reset = w.resetAt && w.resetAt > now ? `, reset ${when(w.resetAt, now)}` : ''
    const room = w.stopAt - w.used
    const advice =
      room > 2 * WARN_BEFORE
        ? 'de la marge, tu peux accélérer'
        : room > WARN_BEFORE
          ? 'dans le rythme'
          : 'ralentis'
    const goal = grant?.week ?? cfg.weekCap
    const perDay =
      w.label === 'Semaine' && w.resetAt && w.resetAt - now > DAY && w.used < goal
        ? ` ; pour finir la semaine à ${pct(goal)} : ≈ ${pct((goal - w.used) / ((w.resetAt - now) / DAY))}/jour`
        : ''
    if (w.lifted) return `- ${w.label} : ${pct(w.used)} utilisé, arrêt levé${reset}${perDay}`
    return `- ${w.label} : ${pct(w.used)} utilisé, permis maintenant ${pct(w.stopAt)}${reset} → ${advice}${perDay}`
  })
  const who =
    mode === 'you'
      ? 'Mode : session de la personne, jamais bloquée (rappel seulement).'
      : 'Mode : agent, arrêt au permis.'
  const rules =
    `Règles${grant ? ' hors autorisation' : ''} : Session, arrêt des agents à ${pct(cfg.sessionStop)} ; Semaine, permis = temps écoulé + ` +
    `${cfg.weekMargin} points (plafond ${pct(cfg.weekCap)}) ; rappel ${WARN_BEFORE} points avant.`
  return [
    ...lines,
    `${who} ${rules}`,
    ...(grant ? [`${describe(grant)}. /debloquer off pour le réactiver.`, relayAdvice(grant)] : []),
    ...(extra.paused ? [`En pause, relance prévue ${clock(extra.paused)}.`] : []),
  ].join('\n')
}

/** « 2h », « 30min », « 1h30 », « 45m », « 1j », « 2d » → ms ; null si illisible. */
export function parseDuration(text: string): number | null {
  const m = text
    .trim()
    .toLowerCase()
    .match(/^(?:(\d+)\s*[jd])?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*(?:min|mn|m)?)?$/)
  if (!m || !text.trim()) return null
  const [, d = '0', h = '0', mn = '0'] = m
  const ms = +d * DAY + +h * HOUR + +mn * MIN
  return ms > 0 ? ms : null
}

/** « 1j 90% », « 2h semaine 90 % session 95 % », « off » → la demande de /debloquer. Un % seul vise la Semaine. */
export function parseArgs(text: string): GrantRequest {
  const request: GrantRequest = {}
  const duree = text.replace(/(session|semaine)?\s*(\d+)\s*%/gi, (_, name: string | undefined, n: string) => {
    request[name?.toLowerCase() === 'session' ? 'session' : 'semaine'] = +n
    return ' '
  })
  return { ...request, duree: duree.trim() }
}

/** Minuit ce soir, à l'heure de Paris. */
function endOfDay(now: number): number {
  const time = new Date(now).toLocaleTimeString('en-GB', { timeZone: 'Europe/Paris' })
  const [h = 0, m = 0, s = 0] = time.split(':').map(Number)
  return now - (now % 1000) + DAY - h * HOUR - m * MIN - s * 1000
}

/** Un plafond en % : absent, un nombre de 1 à 100, ou NaN s'il est illisible. */
function cap(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const n = typeof value === 'string' ? Number(value.replace('%', '').trim()) : value
  return typeof n === 'number' && n >= 1 && n <= 100 ? n : NaN
}

/**
 * De la demande à l'autorisation. duree : « 2h », « 1j », « aujourd'hui » (minuit), une date ISO (celle que recopie un coordinateur),
 * « off », ou rien pour « jusqu'au reset » de la fenêtre plafonnée, sinon de celle qui bloque ou qui rappelle.
 */
export function grantFrom(
  request: GrantRequest,
  limits: UsageLimit[],
  cfg: Config,
  now: number,
): { grant: Grant } | { off: true } | { error: string } {
  const arg = typeof request.duree === 'string' ? request.duree.trim() : ''
  if (arg.toLowerCase() === 'off') return { off: true }
  const week = cap(request.semaine)
  const session = cap(request.session)
  if (Number.isNaN(week) || Number.isNaN(session))
    return { error: 'Plafond illisible : donne un % entre 1 et 100, par exemple 90.' }
  const quote =
    typeof request.autorisation === 'string'
      ? request.autorisation.replace(/\s+/g, ' ').trim().slice(0, 200)
      : ''
  const grant = (until: number) => ({
    grant: {
      until,
      ...(week !== undefined ? { week } : {}),
      ...(session !== undefined ? { session } : {}),
      ...(quote ? { quote } : {}),
    },
  })
  if (/^aujourd.?hui$/i.test(arg)) return grant(endOfDay(now))
  if (/^\d{4}-\d\d-\d\dT/i.test(arg)) {
    const until = Date.parse(arg)
    if (Number.isNaN(until)) return { error: `Date illisible : « ${arg} ».` }
    return until > now
      ? grant(until)
      : { error: `Cette autorisation est expirée depuis ${clock(until)} : demande-en une nouvelle.` }
  }
  if (arg) {
    const ms = parseDuration(arg)
    return ms
      ? grant(now + ms)
      : {
          error: `Durée illisible : « ${arg} ». Exemples : 2h, 30min, 1h30, 1j, aujourd'hui, off, avec ou sans plafond (90%).`,
        }
  }
  const list = windows(limits, cfg, now).filter(w => w.resetAt && w.resetAt > now)
  const capped = week !== undefined ? 'Semaine' : session !== undefined ? 'Session' : undefined
  const pick = capped
    ? list.filter(w => w.label === capped)
    : ([list.filter(w => w.used >= w.stopAt), list.filter(w => w.used >= w.warnAt)].find(g => g.length) ??
      list.filter(w => w.label === 'Session'))
  // pas de reset connu : 5 h
  return grant(pick.length ? Math.max(...pick.map(w => w.resetAt!)) : now + 5 * HOUR)
}
