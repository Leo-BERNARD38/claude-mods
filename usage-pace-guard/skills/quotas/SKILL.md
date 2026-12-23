---
name: quotas
description: Lire les limites d'abonnement Claude de la personne (Session 5 h, Semaine 7 j) et régler son rythme pour tenir jusqu'au reset. À utiliser quand la personne parle de ses quotas, limites, usage ou « où on en est », et avant de lancer une tâche longue, un lot de sous-agents ou un travail qui tourne en fond. Charge le garde-fou usage-pace-guard dans les sessions où ses hooks ne tournent pas (mode projet, Cowork).
---

# Quotas : tenir jusqu'au reset, sans gaspiller

Le garde-fou usage-pace-guard donne à Claude un outil `mcp__usage-pace-guard__quotas` : % Session et Semaine,
quota permis maintenant, heure du reset, conseil (accélérer ou ralentir).

- **Semaine** : le quota permis suit le temps (temps écoulé + 1 jour de marge, jusqu'à 100 %). Beaucoup de
  quota pour peu de jours : accélère. Peu de quota pour beaucoup de jours : ralentis.
- **Session 5 h** : les agents s'arrêtent à 80 %, les 20 % restants sont pour la personne.
- Une session où la personne travaille n'est jamais bloquée : un rappel, au plus.

Ses hooks tournent tout seuls dans Claude Code ; dans le mode projet et Cowork, il faut le charger comme mod
de la session, une fois par session.

## 1. L'outil est-il déjà là ?

Cherche `mcp__usage-pace-guard__quotas` (dans la liste des outils, ou avec ToolSearch, requête « quotas »).
S'il est là, appelle-le, réponds avec ses chiffres et va à l'étape 3. Ne copie rien : le mod tourne déjà.

S'il répond « Pas encore de mesure » : c'est normal juste après le chargement du mod (session neuve, mode
projet, Cowork). Il reçoit les limites avec les réponses du modèle et il lui en faut une complète : souvent
2 tours. Ne conclus pas qu'il est cassé, ne recopie pas le mod. Dis-le en une phrase, finis ton tour, et
rappelle `quotas` au tour suivant (ou programme-toi un rappel avec send_later / ScheduleWakeup si tu tournes
seul). Toujours rien après 2 tours : dis que cette session ne transmet pas les limites, et va au point 6.

## 2. Sinon : charger le mod dans cette session

1. Charge le skill `plugin-authoring` avec l'outil Skill. Son texte nomme le dossier des mods de la session
   (`WHERE TO WRITE IT`, de la forme `/root/.claude/dev-mods/<id>/`). Appelle-le `MODS`.
   Si ce skill n'existe pas dans la session, dis-le en une phrase et va au point 6.
2. Le dossier du plugin est deux niveaux au-dessus du dossier de ce skill (`<base>/../..`) : il contient
   `.claude-plugin/plugin.json` et `hooks/register.ts`. Vérifie-le avec `ls`.
3. Copie-le, sans le dossier `skills` ni ce qui est caché à part `.claude-plugin` :
   ```bash
   SRC="$(cd "<base>/../.." && pwd)"; DST="MODS/usage-pace-guard"
   mkdir -p "$DST" && cp -r "$SRC/.claude-plugin" "$SRC/hooks" "$SRC/types" "$DST/" && rm -rf "$DST/.claude-plugin/types"
   ```
   Si `hooks/register.ts` manque dans `SRC`, prends le dépôt public à la place :
   `git clone --depth 1 https://github.com/Leo-BERNARD38/claude-mods /tmp/claude-mods`, puis
   `SRC=/tmp/claude-mods/usage-pace-guard` et la même copie.
4. Dis à la personne, en une phrase : « Réponds “Turn them on” à la question qui s'affiche : c'est ce qui
   charge le garde-fou quotas dans cette session. » La question n'apparaît qu'une fois par session.
5. Le mod se charge à la fin de ton tour : un avis te le dit, et l'outil `mcp__usage-pace-guard__quotas` arrive.
   Appelle-le alors et donne les chiffres. Les premiers chiffres arrivent souvent au 2e tour (voir l'étape 1). Si la personne refuse, ne repose pas la question.
6. Sans le mod, tu ne peux pas lire les quotas : dis-le simplement, et propose de lire la page
   Paramètres > Utilisation de claude.ai dans le navigateur.

## 3. Pendant une tâche longue

- Appelle `quotas` avant chaque étape lourde ou lot de sous-agents, et environ toutes les 20 actions.
  Suis son conseil : « tu peux accélérer » (lance plus en parallèle), « ralentis » (une chose à la fois).
- Tiens un fichier d'avancement (ce qui est fait, ce qui reste, la prochaine action) dès que la tâche dure.
- Rappel `[usage-pace]` dans les résultats d'outils : ralentis, pas de nouveau lot de sous-agents.
- Refus `[usage-pace] Pause` : mets le fichier d'avancement à jour, puis arrête-toi avec un court point
  d'étape. Le garde-fou relance la tâche quand le quota le permet ; à la relance, relis le fichier d'avancement.
- Refus `[usage-pace] Pause` avec une heure de reprise : programme ta reprise (send_later, ScheduleWakeup)
  si l'outil existe, une session cloud peut dormir et manquer la relance.
- La personne a autorisé à dépasser, dans un message ou dans tes consignes (même relayées par ton
  coordinateur) : débloque toi-même, sans redemander (skill `debloquer`). Sans son accord, ne contourne
  jamais un refus : demande-le.
- Tu coordonnes des threads : ils ont leur propre garde-fou. Transmets l'autorisation en cours dans leurs
  consignes (`quotas` donne la ligne à recopier).
