# Copilot Instructions

## Project Guidelines
- In the UniversalWorkItem.Contract repository, always stay synchronized with the 'additional-fields-via-smart-extensiondata' skill when working on additional fields / SmartExtensionBag behavior, and ask the user if repository code and the skill diverge.
- UniversalWorkItem.Contract may be the source repository for the AdditionalFields base technology; SmartExtensionBag and SmartValueConverter should be made discoverable/downloadable through the dotnet-t4-source-embedding skill/process if that skill is available.

## UniversalWorkItem Connectors
- Untranslatable query filter parts must throw NotSupportedException (never silently dropped).
- Complex queries (AND/OR/NOT/Contains) are mandatory.
- Full-entity updates must never cause data loss.
- No change-tracking should be built; prefer opt-in lists like fields allowed to be cleared.
- FUSE-level feature concepts are filed as epics in the corresponding FUSE repo (doc/epics).