# Revue de sécurité et de conformité — xray-mcp 1.1.0

- **Date** : 2026-12-10
- **Base revue** : fork de `github.com/c4m3lblue-star/xray-mcp` (commit `6fbf64f`)
- **Cible** : Xray Cloud (région globale), utilisé depuis Claude Code en transport `stdio`
- **Méthode** : lecture complète de `src/`, `npm audit`, validation de chaque requête GraphQL contre le schéma
  Xray Cloud obtenu par introspection (lecture seule), lecture des statuts configurés sur l'instance.

## Synthèse

| # | Constat | Gravité | État |
|---|---|---|---|
| S1 | Dépendances vulnérables (SDK MCP ≤ 1.31, axios 1.18, cross-spawn, proxy-addr…) : 12 alertes dont 2 critiques | Haute | Corrigé : `npm audit fix`, 0 vulnérabilité |
| S2 | Clés Jira interpolées dans le JQL (`key = '${testKey}'`) : une clé forgée, par exemple par injection de prompt, peut faire viser un autre ticket. Combiné à `delete_test_case`, cela peut **supprimer un autre test que celui demandé** | Haute | Corrigé : clés et clés projet validées par regex avant tout appel, et vérification que la clé renvoyée par Xray est bien celle demandée |
| S3 | `delete_test_case` exposé sans garde-fou | Moyenne | Corrigé : masqué par défaut, activable avec `XRAY_ENABLE_DELETE=true` |
| S4 | Aucun mode lecture seule pour les profils qui ne font que consulter | Moyenne | Ajouté : `XRAY_READ_ONLY=true` masque tous les outils d'écriture |
| S5 | Authentification sur une URL codée en dur (`/api/v1`, région globale) ; pas de contrôle https ; redirections suivies avec le jeton | Moyenne | Corrigé : `XRAY_BASE_URL` (https obligatoire), authentification sur la même base, `maxRedirects: 0`, timeouts |
| S6 | Erreur d'authentification : `error.response.data` repris dans le message | Basse | Corrigé : seul le code HTTP est remonté |
| S7 | Arguments des outils transtypés sans contrôle (`args.x as string`) | Basse | Corrigé : validation de type et de présence de chaque argument |
| S8 | Secrets en clair dans `~/.claude.json` (`env` de la config MCP) | Moyenne | Procédure : variables d'environnement utilisateur, une clé API **personnelle** par personne (voir README) |
| S9 | Recherche JQL libre (`search_*`) | Info | Accepté : lecture seule, bornée par les droits Jira du propriétaire de la clé |
| S10 | Contenu Xray (descriptions de tests) renvoyé au modèle : vecteur d'injection de prompt | Info | Risque inhérent aux MCP ; atténué par S2, S3 et les permissions recommandées |

## Correctifs fonctionnels (API / GraphQL)

| # | Constat | État |
|---|---|---|
| F1 | `removeTestsFromTestPlan` et `removeTestsFromTestSet` renvoient un `String` : la sélection `{ removedTests warning }` était refusée par le schéma, donc **ces outils échouaient toujours** | Corrigé |
| F2 | `update_test_run_status` imposait `TODO/PASS/FAIL/ABORTED/…`, alors que Xray Cloud utilise par défaut `PASSED, FAILED, TO DO, EXECUTING` et que chaque instance peut ajouter ses propres statuts : la plupart des valeurs proposées étaient invalides et les statuts personnalisés inaccessibles | Corrigé : validation dynamique via `getStatuses`, plus le nouvel outil `get_test_run_statuses` |
| F3 | `update_test_case` annoncé mais levait toujours une erreur | Supprimé (passer par le MCP Jira) |
| F4 | `testRuns(limit: 100)` tronquait silencieusement les exécutions de plus de 100 tests | Corrigé : pagination complète dans `get_test_execution` |
| F5 | `maxResults` non borné (Xray refuse au-delà de 100), pas de pagination | Corrigé : borné entre 1 et 100, paramètre `start` ajouté |
| F6 | Ajout ou retrait de tests et création de conteneurs : seuls les `issueId` numériques étaient acceptés | Amélioré : clés Jira acceptées et résolues |
| F7 | `executedBy` absent du schéma (correctif local antérieur, non commité) | Intégré : `executedById` |
| F8 | `createTest` envoyait `unstructured` pour tous les types ; lien `self` factice (`your-jira-instance`) | Corrigé : `unstructured` seulement pour les tests Generic ; lien construit seulement si `XRAY_JIRA_BASE_URL` est défini |
| F9 | Jeton non renouvelé en cas de 401 | Corrigé : une seule ré-authentification |

## Garde-fous de non-régression

- `tests/fixtures/xray-cloud-schema.json` : instantané du schéma Xray Cloud (générique, sans donnée tenant).
- `tests/unit/hardening.test.ts` : chaque requête émise par le client est validée contre ce schéma, en plus des
  tests d'injection, d'authentification, de résolution de clés et de pagination.
- Rafraîchir l'instantané quand Xray fait évoluer son API (requête d'introspection avec une clé valide).

## Permissions Claude Code recommandées

Dans `~/.claude/settings.json`, autoriser la lecture et garder l'écriture sur confirmation :

```json
{
  "permissions": {
    "allow": [
      "mcp__xray__get_*",
      "mcp__xray__search_*"
    ],
    "ask": [
      "mcp__xray__create_*",
      "mcp__xray__add_*",
      "mcp__xray__remove_*",
      "mcp__xray__update_*",
      "mcp__xray__delete_*"
    ]
  }
}
```

(Adapter le préfixe `mcp__xray__` au nom donné au serveur lors de `claude mcp add`.)

## Hors périmètre / limites

- Aucun test d'intégration n'a été rejoué contre l'instance réelle : seules l'introspection et la lecture des
  statuts ont été faites (aucune écriture).
- Le dépôt amont est personnel et peu actif : ce fork devient la référence ; suivre l'amont au cas par cas.
- Les règles internes de chaque organisation sur l'usage de clés API par des agents IA restent à confirmer
  avec son responsable sécurité.
