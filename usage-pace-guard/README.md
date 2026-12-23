# usage-pace-guard

Mod Claude Code : Claude gère lui-même ses quotas pour tenir jusqu'au reset de la semaine et la finir près
de 100 %, sans tout griller dès le lundi, et sans jamais te bloquer.

À installer là où tournent tes agents. Pour voir tes quotas en bas de l'écran, c'est l'autre mod,
[usage-pace](../usage-pace) (affichage seul, indépendant de celui-ci).

## Les règles

| Fenêtre | Rappel « ralentis » | Arrêt des agents |
| --- | --- | --- |
| **Semaine** | 5 points avant l'arrêt | quota permis = % de temps écoulé + 14 points (≈ 1 jour), plafonné à 100 |
| **Session 5 h** | 75 % | 80 % : les 20 % restants sont ta réserve |

Exemples pour la Semaine :

- lundi soir, 1 jour écoulé (14 %) : permis 28 %. Un agent à 30 % s'arrête et repart quand le temps a rattrapé ;
- dimanche à 5 h du reset (97 % écoulé) : permis 100 %. L'agent va jusqu'au bout ;
- 40 % utilisés à 2 jours du reset : permis 85 %, l'outil `quotas` dit « tu peux accélérer, ≈ 30 %/jour ».

## Agent ou toi ?

Une session où **tu** travailles n'est jamais bloquée : au plus un rappel.

| Mode | Quand |
| --- | --- |
| toi | la conversation principale, lancée par un message que tu as tapé (terminal, app, web, téléphone, SDK) |
| agent | un sous-agent (outil Agent), même dans ta session ; un tour lancé par une tâche planifiée, une autre session Claude, un coordinateur, la reprise auto |

Forcer le mode : variable d'environnement `USAGE_PACE_AGENT=1` (toujours agent, par exemple dans
l'environnement cloud de tes agents ou un script `claude -p`) ou `USAGE_PACE_AGENT=0` (jamais bloqué).
Une session cloud lancée depuis le web ou par l'API arrive comme « SDK », donc comme toi : pose
`USAGE_PACE_AGENT=1` dans l'environnement de tes agents. Dans un tel environnement, ta propre conversation
est traitée comme un agent : pour continuer, dis à Claude qu'il peut dépasser (voir plus bas).

## Ce qui se passe

| Quand | Ce qui se passe |
| --- | --- |
| à tout moment | Claude a un outil `quotas` : % Session / Semaine, permis maintenant, reset, conseil. |
| au rappel | après un résultat d'outil, Claude lit « ralentis » (tous les 15 appels). |
| à l'arrêt (agent) | les outils sont refusés, sauf `Write`/`Edit`/`Read` et les tâches, pour noter où il en est. |
| fin de l'échange | pause ; la barre d'état affiche l'heure de reprise. |
| quota de nouveau permis | la tâche est relancée par un prompt automatique (« relis ton fichier d'avancement »). |
| tu écris toi-même | la relance prévue est annulée : tu as repris la main. |

## Autoriser un dépassement

Dis-le à Claude, dans tes mots : « tu peux dépasser aujourd'hui », « va jusqu'à 90 % ». Il règle le garde-fou
lui-même. Sans ton accord, le garde-fou reste en place.

| Où | Comment |
| --- | --- |
| partout (local, cloud, app, téléphone, projet) | écris-le à Claude, ou `/usage-pace-guard:debloquer` (skill) |
| Claude Code en local | aussi `/debloquer`, la commande rapide (sans passer par le modèle) |

- sans argument : jusqu'au reset de la fenêtre qui bloquait, sans plafond ;
- `2h` (ou `30min`, `1h30`, `1j`) : pour cette durée ; `aujourd'hui` : jusqu'à minuit ;
- `90%` : plafond Semaine à 90 %. `1j 90%` combine les deux ; `session 95%` plafonne la Session 5 h ;
- `off` : réactive le garde-fou tout de suite.

Pendant une autorisation, les % que tu as donnés sont les seuls plafonds : « jusqu'à 90 % » lève aussi l'arrêt
de la Session à 80 %. Pour changer de plafond, redis-le.

**En mode projet**, tu le dis une fois, au coordinateur. Chaque thread a sa propre machine, donc son propre
garde-fou : le coordinateur reçoit une ligne toute prête (avec l'heure de fin exacte), à mettre dans les
consignes de ses nouveaux threads et à envoyer à ceux qui tournent déjà. Le garde-fou de chaque thread
l'applique lui-même dès qu'il la reçoit, même en pause, et le thread garde son travail en cours. Le
coordinateur a un rappel s'il lance un thread sans elle.

**Ce qui protège encore** : la ligne n'est lue que dans tes messages et ceux d'autres sessions Claude, jamais
dans un commentaire GitHub, un fichier ou une tâche planifiée. Un agent qui débloque avec l'outil doit citer
ta phrase, et `quotas` l'affiche. C'est une consigne, pas une serrure : le garde-fou ne vérifie pas que la
phrase est bien de toi.

L'autorisation est notée dans `~/.usage-pace/garde-fou.json` : tous les agents de la machine la voient,
sous-agents compris, et un agent en pause reprend dans les 30 s.

## Pendant une pause

Restent permis : `Write`/`Edit`/`Read`/`Grep`/`Glob`, les tâches, `Skill` et `ToolSearch`, les outils de
reprise (`send_later`, `ScheduleWakeup`, tâches programmées) et de quoi demander ton accord (question, message
à une autre session). Le refus dit à l'agent de programmer sa reprise :
une session cloud peut dormir et manquer la relance automatique.

## Réglages

Menu `/config`, ou `pluginConfigs.usage-pace-guard` dans `settings.json`. Les valeurs par défaut sont
celles qui s'appliquent partout où `/config` n'arrive pas (cloud, SSH, WSL).

| Réglage | Défaut | Rôle |
| --- | --- | --- |
| `semaine_marge` | 14 | avance permise sur le temps écoulé, en points (14 ≈ 1 jour) |
| `semaine_plafond` | 100 | le quota Semaine permis ne dépasse jamais ce % |
| `session_arret` | 80 | arrêt des agents sur la Session 5 h |
| `reprise_auto` | oui | relancer la tâche toute seule |

## Installer

```
/plugin install usage-pace-guard --marketplace Leo-BERNARD38/claude-mods
```

Ou à la main depuis ce dossier : `sh install.sh` (macOS / Linux) ou `install.ps1` (Windows).

**Mode projet / Cowork** : l'app y charge les skills des plugins, pas leurs hooks. Le skill `quotas`
s'en charge : il copie le mod dans les mods de la session et te demande « Turn them on » (une fois par session).
Les quotas arrivent avec les réponses du modèle : dans une session neuve, l'outil `quotas` répond souvent
« Pas encore de mesure » au 1er tour, et donne les chiffres au 2e.

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `hooks/guard.ts` | les calculs : seuils, rappel, refus, conseil, autorisation et sa transmission |
| `hooks/register.ts` | le câblage : mesures, outils `quotas` et `debloquer`, `/debloquer`, mode agent / toi, pause, reprise |
| `skills/quotas/SKILL.md` | charge le garde-fou là où les hooks ne tournent pas (mode projet, Cowork) |
| `skills/debloquer/SKILL.md` | `/usage-pace-guard:debloquer` : autoriser un dépassement partout, y compris dans le cloud et les projets |
| `types/index.d.ts` | l'état du mod |

## Vérifier

```
claude plugin validate .
claude plugin test .
npx tsc -p .
```
