# Backlog

## Modifier la définition Xray d'un test existant

**Contexte** : l'ancien outil `update_test_case` a été retiré en 1.1.0 parce qu'il échouait à chaque appel. Il
reste impossible de modifier un test existant depuis le MCP.

**Périmètre** : la partie Xray d'un test, la seule accessible avec une clé API Xray. Les champs Jira (résumé,
description, labels, priorité, composants) restent hors périmètre : ils passent par l'API ou le MCP Jira.

Outils à ajouter, tous des outils d'écriture, donc masqués avec `XRAY_READ_ONLY=true` :

| Outil | Mutation GraphQL Xray Cloud | Remarque |
|---|---|---|
| `add_test_step` | `addTestStep` | Tests Manual : action, données, résultat attendu |
| `update_test_step` | `updateTestStep` | Identifiant d'étape obtenu par `get_test_case` (`steps.id`) |
| `remove_test_step` | `removeTestStep` / `removeAllTestSteps` | Destructif : le retrait de toutes les étapes reste soumis à `XRAY_ENABLE_DELETE` |
| `update_gherkin_definition` | `updateGherkinTestDefinition` | Tests Cucumber |
| `update_generic_definition` | `updateUnstructuredTestDefinition` | Tests Generic |
| `update_test_type` | `updateTestType` | Manual, Cucumber ou Generic |

**Critères d'acceptation**
- Les outils acceptent une clé de test (`PROJ-123`), résolue en `issueId` comme les autres outils.
- Chaque nouvelle requête est couverte par le test de conformité au schéma (`tests/unit/hardening.test.ts`).
  Vérifier les signatures exactes dans `tests/fixtures/xray-cloud-schema.json` avant d'écrire le code.
- Le README, le CHANGELOG et les permissions recommandées de `SECURITY_REVIEW.md` (`mcp__xray__update_*` en *ask*)
  sont à jour.

## Autres pistes

- **Importer des résultats d'exécution** (Robot Framework `output.xml`, JUnit) : de préférence avec un script ou
  une étape de CI qui appelle `POST /api/v2/import/execution/robot`, plutôt qu'un outil MCP. Un fichier `output.xml`
  complet coûte trop cher en tokens pour passer par le modèle.
- **Rafraîchir l'instantané du schéma** : ajouter un script `npm run schema:refresh`, qui fait une introspection
  avec une clé valide, pour suivre les évolutions de l'API Xray.
- **Publier une release** (tag et `dist/` attaché, ou package npm) pour ne plus imposer `npm run build` à
  l'installation.
