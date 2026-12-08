// Entry point bundled into the ApexNarrator static resource (window.ApexNarrator)
export { extractFacts } from "./apexFacts.mjs";
export { explain, explainFact, humanize, inContext, narrate } from "./explain.mjs";
export { traceTrigger } from "./trace.mjs";
export { summarizeTrace, humanizeName, objectLabel } from "./summary.mjs";
export { buildStory } from "./story.mjs";
export { explainSettings, readableWhere, settingsPurpose, settingsTypesOf } from "./settings.mjs";
export { findFieldUsage, fieldVerdict, groupDependencies, stripComments, stripStrings } from "./fieldUsage.mjs";
export { explainFormula, explainValidationRule, parseFormula } from "./formula.mjs";
export { explainFlow } from "./flow.mjs";
export { findReportUsage, matchToken } from "./reports.mjs";
export { explainWorkflowRule } from "./workflow.mjs";
export { buildOrgGuide, guideToMarkdown, guideToHtml, linksFromFacts, jobEntryTrigger } from "./orgGuide.mjs";
export { buildBusinessGuide, businessToMarkdown, businessToHtml, journeyFacts } from "./businessGuide.mjs";
export const version = "0.11.0";
