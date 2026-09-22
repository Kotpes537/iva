import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const target = resolve("node_modules/eve/dist/src/harness/tool-loop.js");
const marker = "__ivaToolBudgetStore";
const source = readFileSync(target, "utf8");

if (source.includes(marker)) {
  console.log("eve tool budget patch already applied");
  process.exit(0);
}

const setupAnchor =
  "let Me=await hydrateSandboxAttachments(Z.nonSystemMessages),prepareModelCallInput=e=>{";
const setupV1 =
  'let ivaConfiguredToolSteps=Number.parseInt(process.env.IVA_MAX_TOOL_STEPS??"32",10),ivaMaxToolSteps=Number.isFinite(ivaConfiguredToolSteps)?Math.max(4,Math.min(128,ivaConfiguredToolSteps)):32,ivaToolBudgetExhausted=O.stepIndex>=ivaMaxToolSteps,Me=await hydrateSandboxAttachments(Z.nonSystemMessages),prepareModelCallInput=e=>{';
const setupV2 =
  'let Me=await hydrateSandboxAttachments(Z.nonSystemMessages),ivaBudgetText=JSON.stringify(Me),ivaRequestedToolSteps=/\\[IVA_TOOL_STEP_LIMIT=(\\d+)\\]/u.exec(ivaBudgetText)?.[1],ivaConfiguredToolSteps=Number.parseInt(ivaRequestedToolSteps??process.env.IVA_MAX_TOOL_STEPS??"32",10),ivaMaxToolSteps=Number.isFinite(ivaConfiguredToolSteps)?Math.max(4,Math.min(128,ivaConfiguredToolSteps)):32,ivaToolBudgetExhausted=O.stepIndex>=ivaMaxToolSteps,ivaRequestedOutputTokens=/\\[IVA_OUTPUT_TOKEN_LIMIT=(\\d+)\\]/u.exec(ivaBudgetText)?.[1],ivaConfiguredOutputTokens=ivaRequestedOutputTokens===void 0?NaN:Number.parseInt(ivaRequestedOutputTokens,10),ivaOutputTokenLimit=Number.isFinite(ivaConfiguredOutputTokens)?Math.max(256,Math.min(8192,ivaConfiguredOutputTokens)):void 0,prepareModelCallInput=e=>{';
const setupReplacement =
  'let Me=await hydrateSandboxAttachments(Z.nonSystemMessages),ivaBudgetText=JSON.stringify(Me),ivaRequestedToolSteps=/\\[IVA_TOOL_STEP_LIMIT=(\\d+)\\]/u.exec(ivaBudgetText)?.[1],ivaRequestedOutputTokens=/\\[IVA_OUTPUT_TOKEN_LIMIT=(\\d+)\\]/u.exec(ivaBudgetText)?.[1],ivaBudgetStore=globalThis.__ivaToolBudgetStore??=new Map,ivaBudgetKey=`${D.sessionId}:${O.turnId}`,ivaStoredBudget=ivaBudgetStore.get(ivaBudgetKey),ivaEffectiveToolSteps=ivaRequestedToolSteps??ivaStoredBudget?.steps,ivaEffectiveOutputTokens=ivaRequestedOutputTokens??ivaStoredBudget?.outputTokens,ivaRememberBudget=ivaRequestedToolSteps===void 0&&ivaRequestedOutputTokens===void 0?void 0:ivaBudgetStore.set(ivaBudgetKey,{steps:ivaEffectiveToolSteps,outputTokens:ivaEffectiveOutputTokens}),ivaPruneBudget=ivaBudgetStore.size>1024?ivaBudgetStore.delete(ivaBudgetStore.keys().next().value):void 0,ivaConfiguredToolSteps=Number.parseInt(ivaEffectiveToolSteps??process.env.IVA_MAX_TOOL_STEPS??"32",10),ivaMaxToolSteps=Number.isFinite(ivaConfiguredToolSteps)?Math.max(4,Math.min(128,ivaConfiguredToolSteps)):32,ivaToolBudgetExhausted=O.stepIndex>=ivaMaxToolSteps,ivaConfiguredOutputTokens=ivaEffectiveOutputTokens===void 0?NaN:Number.parseInt(ivaEffectiveOutputTokens,10),ivaOutputTokenLimit=Number.isFinite(ivaConfiguredOutputTokens)?Math.max(256,Math.min(8192,ivaConfiguredOutputTokens)):void 0,prepareModelCallInput=e=>{';

const toolsAnchor = "D=p.session;let m=p.modelTools,h=";
const toolsReplacement =
  "D=p.session;let m=p.modelTools;if(ivaToolBudgetExhausted){let e=m[FINAL_OUTPUT_TOOL_NAME];m=e===void 0?{}:{[FINAL_OUTPUT_TOOL_NAME]:e}}let h=";

const promptAnchor = "Fe=prepareModelCallInput(),Ie=";
const promptV1 =
  'Fe=prepareModelCallInput(ivaToolBudgetExhausted?`The ${marker} limit of ${ivaMaxToolSteps} model/tool steps has been reached. Do not call any more tools. Return the best complete final answer now using only the results already collected. Be explicit about anything that remains incomplete.`:void 0),Ie=';
const promptReplacement =
  'Fe=prepareModelCallInput(ivaToolBudgetExhausted?`The IVA_MAX_TOOL_STEPS limit of ${ivaMaxToolSteps} model/tool steps has been reached. Do not call any more tools. Return the best complete final answer now using only the results already collected. Be explicit about anything that remains incomplete.`:void 0),Ie=';

const modelAnchor = "b=new ToolLoopAgent({headers:De,instructions:n,model:J,";
const modelReplacement =
  "b=new ToolLoopAgent({headers:De,instructions:n,...(ivaOutputTokenLimit===void 0?{}:{maxOutputTokens:ivaOutputTokenLimit}),model:J,";

function replaceOnce(text, anchor, replacement) {
  const first = text.indexOf(anchor);
  const last = text.lastIndexOf(anchor);
  if (first < 0 || first !== last) {
    throw new Error(
      `Eve ${marker} patch refused: expected exactly one anchor ${JSON.stringify(anchor)}`,
    );
  }
  return text.slice(0, first) + replacement + text.slice(first + anchor.length);
}

let patched = source;
patched = patched.includes(setupV2)
  ? replaceOnce(patched, setupV2, setupReplacement)
  : patched.includes(setupV1)
    ? replaceOnce(patched, setupV1, setupReplacement)
    : replaceOnce(patched, setupAnchor, setupReplacement);
if (!patched.includes(toolsReplacement))
  patched = replaceOnce(patched, toolsAnchor, toolsReplacement);
if (!patched.includes(promptReplacement))
  patched = patched.includes(promptV1)
    ? replaceOnce(patched, promptV1, promptReplacement)
    : replaceOnce(patched, promptAnchor, promptReplacement);
if (!patched.includes(modelReplacement))
  patched = replaceOnce(patched, modelAnchor, modelReplacement);
writeFileSync(target, patched, "utf8");
console.log("eve tool budget patch applied");
