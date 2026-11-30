/* global structuredClone */
import test from "node:test";
import assert from "node:assert/strict";
import {
  validateStore,
  validateDefinition,
  validateValue,
  normalizeNumericValueDomain,
  resolveDefinition,
  publishDefinition,
  copyContext,
  contextReferences,
  definitionUsage
} from "../webapp/model/configuration.ts";
import {
  appendConstraintPredicate,
  activeConstraintEffects,
  constraintEffectAllowedValues,
  constraintMaximumSelections,
  constraintRelationshipsForRule,
  reconcileConstrainedSelection,
  createConstraintRule,
  constraintOperatorsFor,
  buildConstraintRuleSamples,
  detectConstraintConflicts,
  formatConstraintExpression,
  hasLegacyDefaultConstraintAction,
  isConstraintRuleAst,
  normalizeConstraintConditionForDesigner,
  UNCATEGORIZED_BUSINESS_GROUP_ID,
  removeConstraintExpressionAtPath,
  previewConstraintRules,
  simulateConstraintActions,
  migrateLegacyConstraintRuleAst,
  parseConstraintExpression,
  validateConstraintRule
} from "../webapp/model/constraintRules.ts";
import {
  createSeed as createConfigurationSeed,
  ensureConstraintSampleFeatures as ensureMockConstraintSampleFeatures,
  ensureChineseSUVMockData as ensureMockChineseSUVData
} from "../webapp/mock/configurationMockData.ts";
import { constraintRuleSamples } from "../webapp/mock/constraintRuleSamples.ts";
import { createComplexConstraintAIResponseSamples } from "../webapp/mock/constraintAIResponseSamples.ts";
import { assignConstraintRelationshipLanes } from "../webapp/controller/configuration/ConstraintRelationshipOverlay.ts";

const configurationMockHelpers = { validateStore, resolveDefinition };
const createSeed = () => createConfigurationSeed(configurationMockHelpers);
const ensureConstraintSampleFeatures = (store) =>
  ensureMockConstraintSampleFeatures(store, configurationMockHelpers);
const ensureChineseSUVMockData = (store) =>
  ensureMockChineseSUVData(store, configurationMockHelpers);
const createConstraintRuleSamples = (features) =>
  buildConstraintRuleSamples(constraintRuleSamples, features);

test("constraint rules keep business group separate from their AST", () => {
  const ast = {
    condition: { type: "EQUALS", feature: "DRIVE_TYPE", value: "AWD" },
    actions: []
  };
  const unclassified = createConstraintRule({
    id: "rule-unclassified",
    code: "CR-UNCLASSIFIED",
    name: "Unclassified rule",
    ast
  });
  assert.equal(unclassified.businessGroupId, UNCATEGORIZED_BUSINESS_GROUP_ID);
  assert.equal(unclassified.ruleType, undefined);

  const classified = createConstraintRule({
    id: "rule-classified",
    code: "CR-CLASSIFIED",
    name: "Powertrain rule",
    businessGroupId: "group-powertrain",
    ruleType: "RESTRICT",
    ast
  });
  assert.equal(classified.businessGroupId, "group-powertrain");
  assert.equal(classified.ruleType, "RESTRICT");
  assert.equal(classified.status, "Draft");
});

test("seed vocabulary has valid links and all ten data types", () => {
  const store = createSeed();
  assert.deepEqual(validateStore(store), []);
  assert.equal(new Set(store.definitions.map((d) => d.dataType)).size, 10);
  assert.equal(definitionUsage(store, "def-VEHICLE_REGION").length, 7);
});

test("SUV seed uses detailed Chinese feature-model data", () => {
  const store = createSeed();
  const context = store.contexts.find((item) => item.id === "ctx-SUV");
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const products = store.products.filter((product) => product.familyId === context.productFamilyId);

  assert.equal(context.name, "SUV 系列配置");
  assert.ok(features.length >= 50);
  assert.ok(features.every((feature) => /[\u4e00-\u9fff]/.test(feature.name)));
  assert.ok(products.every((product) => product.productType === "Product Model"));
  assert.ok(products.every((product) => product.status === "In Development"));
  assert.deepEqual(
    products.map((product) => product.market),
    ["CN", "CN", "JP", "JP", "Global", "Global"]
  );
  assert.ok(
    store.groups.some((group) => group.contextId === context.id && group.name === "安全与驾驶辅助")
  );
  assert.ok(
    store.groups.some((group) => group.contextId === context.id && group.name === "底盘与操控")
  );
  assert.equal(features.find((feature) => feature.code === "SUV_BODY_COLOR").name, "车身颜色");
  assert.deepEqual(
    features
      .find((feature) => feature.code === "SUV_BODY_COLOR")
      .domain.values.map((value) => value.value),
    ["雪山白", "曜石黑", "星河灰", "远峰蓝", "赤霞橙"]
  );
  assert.equal(features.find((feature) => feature.code === "SUNROOF_TYPE").name, "天窗类型");
  assert.equal(
    features.find((feature) => feature.code === "SUNROOF_TYPE").domain.values[1].value,
    "全景天窗"
  );
  assert.equal(
    features.find((feature) => feature.code === "PLATFORM").domain.referenceTarget,
    "整车平台目录"
  );
});

test("SUV mock migration is idempotent and preserves custom edits and other contexts", () => {
  const legacy = createSeed();
  const addedFeatureCodes = new Set(
    legacy.definitions
      .filter((definition) => definition.code.startsWith("SUV_"))
      .map((definition) => definition.code)
  );
  const addedFeatureIds = new Set(
    legacy.definitions
      .filter((definition) => addedFeatureCodes.has(definition.code))
      .map((definition) => definition.id)
  );
  const addedFamilyIds = new Set(
    legacy.references
      .filter((reference) => addedFeatureIds.has(reference.featureDefinitionId))
      .map((reference) => reference.familyId)
  );
  legacy.references = legacy.references.filter(
    (reference) => !addedFamilyIds.has(reference.familyId)
  );
  legacy.families = legacy.families.filter((family) => !addedFamilyIds.has(family.id));
  legacy.definitions = legacy.definitions.filter(
    (definition) => !addedFeatureCodes.has(definition.code)
  );
  legacy.groups = legacy.groups.filter(
    (group) => !["CHASSIS", "SAFETY", "COMFORT"].includes(group.code)
  );

  const suvReferences = contextReferences(legacy, "ctx-SUV");
  const suvDefinitionIds = new Set(suvReferences.map((reference) => reference.featureDefinitionId));
  for (const reference of suvReferences) {
    if (
      legacy.definitions.some(
        (definition) => definition.id === reference.featureDefinitionId && definition.version === 1
      )
    )
      reference.definitionVersion = 1;
  }
  legacy.definitions = legacy.definitions.filter(
    (definition) => !suvDefinitionIds.has(definition.id) || definition.version === 1
  );
  legacy.contexts.find((context) => context.id === "ctx-SUV").name = "SUV Series Configuration";
  legacy.groups.find((group) => group.id === "SUV-INTERIOR").name = "Interior";
  const seatFamily = legacy.families.find((family) => family.id === "SUV-INTERIOR-FAM_SEAT");
  seatFamily.name = "Seat Material";
  seatFamily.displayName = "Seat Material";
  seatFamily.description = "What material should the seats use?";
  seatFamily.businessQuestion = "What material should the seats use?";
  const sunroofReference = suvReferences.find(
    (reference) => resolveDefinition(legacy, reference).code === "SUNROOF_TYPE"
  );
  resolveDefinition(legacy, sunroofReference).name = "自定义天窗名称";

  const migrated = ensureChineseSUVMockData(legacy);
  const migratedAgain = ensureChineseSUVMockData(migrated);
  const driveReference = contextReferences(migrated, "ctx-SUV").find(
    (reference) => resolveDefinition(migrated, reference).code === "DRIVE_TYPE"
  );
  const sedanDrive = contextReferences(migrated, "ctx-SEDAN").find(
    (reference) => resolveDefinition(migrated, reference).code === "DRIVE_TYPE"
  );

  assert.equal(migrated.contexts.find((context) => context.id === "ctx-SUV").name, "SUV 系列配置");
  assert.equal(resolveDefinition(migrated, driveReference).name, "驱动形式");
  assert.equal(resolveDefinition(migrated, sedanDrive).name, "Drive Type");
  assert.equal(
    resolveDefinition(
      migrated,
      contextReferences(migrated, "ctx-SUV").find(
        (reference) => resolveDefinition(migrated, reference).code === "SUV_BODY_COLOR"
      )
    ).name,
    "车身颜色"
  );
  assert.equal(
    resolveDefinition(
      migrated,
      contextReferences(migrated, "ctx-SUV").find(
        (reference) => resolveDefinition(migrated, reference).code === "SUNROOF_TYPE"
      )
    ).name,
    "自定义天窗名称"
  );
  assert.deepEqual(migratedAgain, migrated);
  assert.deepEqual(validateStore(migrated), []);
});

test("publishing a reusable definition never changes existing references", () => {
  const store = createSeed();
  const ref = store.references.find((r) => r.featureDefinitionId === "def-DRIVE_TYPE");
  const original = structuredClone(resolveDefinition(store, ref));
  const edited = structuredClone(original);
  edited.name = "Drive Type revised";
  edited.domain.values.pop();
  const next = publishDefinition(store, edited);
  assert.equal(next.version, original.version + 1);
  assert.deepEqual(resolveDefinition(store, ref), original);
  ref.definitionVersion = next.version;
  assert.equal(resolveDefinition(store, ref).name, "Drive Type revised");
  assert.deepEqual(validateStore(store), []);
});

test("context copy isolates local definitions, products and profile but reuses enterprise IDs", () => {
  const store = createSeed();
  const original = contextReferences(store, "ctx-SUV");
  const copy = copyContext(store, "ctx-SUV", "CTX-COPY", "SUV copy");
  assert.equal(copy.status, "Draft");
  assert.notEqual(copy.profileId, "profile-SUV");
  assert.notEqual(copy.productFamilyId, "pf-SUV");
  const copied = contextReferences(store, copy.id);
  assert.equal(copied.length, original.length);
  for (let i = 0; i < original.length; i++) {
    const source = resolveDefinition(store, original[i]);
    assert.equal(
      copied[i].featureDefinitionId === source.id,
      source.sourceType === "Enterprise Library"
    );
  }
  assert.deepEqual(validateStore(store), []);
});

test("imports reject broken references, duplicate codes and invalid profile shapes", () => {
  const store = createSeed();
  store.references[0].definitionVersion = 900;
  assert.ok(validateStore(store).includes("引用的特征版本不存在"));
  store.references[0].definitionVersion = 1;
  store.contexts[1].code = store.contexts[0].code;
  assert.ok(validateStore(store).some((e) => e.includes("Context 编码重复")));
  delete store.profiles[0].featureSourceMode;
  assert.ok(validateStore(store).includes("对象字段缺失或类型无效"));
  assert.ok(validateStore(null).length);
});

test("numeric domain checks bounds, integer values, ranges and step without float drift", () => {
  const store = createSeed();
  const battery = store.definitions.find((d) => d.code === "BATTERY_CAPACITY");
  assert.deepEqual(validateValue(battery, 50), []);
  assert.ok(validateValue(battery, 42).length);
  assert.ok(validateValue(battery, 155).length);
  const integer = store.definitions.find((d) => d.code === "SEAT_COUNT");
  assert.ok(validateValue(integer, 3.5).length);
  const range = store.definitions.find((d) => d.code === "TEMPERATURE");
  assert.deepEqual(validateValue(range, "-20 ~ 60"), []);
  assert.ok(validateValue(range, "60 ~ -20").length);
  assert.ok(validateValue(range, "~").length);
  battery.domain = { values: [], minimum: 0, maximum: 1, step: 0.1 };
  assert.deepEqual(validateValue(battery, 0.3), []);
});

test("integer and decimal domains treat zero-to-zero as an unrestricted range", () => {
  const domain = { values: [], minimum: 0, maximum: 0, step: 1 };
  const integerDomain = normalizeNumericValueDomain(domain, "Integer");
  const decimalDomain = normalizeNumericValueDomain(domain, "Decimal");

  assert.equal(integerDomain.minimum, undefined);
  assert.equal(integerDomain.maximum, undefined);
  assert.equal(decimalDomain.minimum, undefined);
  assert.equal(decimalDomain.maximum, undefined);
  assert.equal(integerDomain.step, 1);
  assert.deepEqual(domain, { values: [], minimum: 0, maximum: 0, step: 1 });
  assert.deepEqual(
    normalizeNumericValueDomain({ values: [], minimum: 0, maximum: 10 }, "Decimal"),
    { values: [], minimum: 0, maximum: 10 }
  );
  assert.deepEqual(normalizeNumericValueDomain(domain, "Range"), domain);
});

test("enum defaults, inactive values, date boundaries and string patterns are validated", () => {
  const store = createSeed();
  const drive = store.definitions.find((d) => d.code === "DRIVE_TYPE");
  drive.domain.values[0].defaultValue = true;
  drive.domain.values[1].defaultValue = true;
  assert.ok(validateDefinition(drive).some((e) => e.includes("一个默认值")));
  drive.domain.values[0].active = false;
  assert.ok(validateValue(drive, "FWD").length);
  const date = store.definitions.find((d) => d.code === "PRODUCTION_DATE");
  assert.ok(validateValue(date, "2026-02-31").length);
  assert.ok(validateValue(date, "2025-12-31").length);
  assert.deepEqual(validateValue(date, "2028-02-29"), []);
  const theme = store.definitions.find((d) => d.code === "INTERIOR_THEME");
  theme.domain.pattern = "^[A-Z]+$";
  assert.deepEqual(validateValue(theme, "SPORT"), []);
  assert.ok(validateValue(theme, "sport").length);
  theme.domain.pattern = "[";
  assert.ok(validateDefinition(theme).some((e) => e.includes("表达式无效")));
});

test("features use data types directly and discrete choices belong to one feature domain", () => {
  const store = createSeed();
  const functional = store.definitions.find((d) => d.code === "STEERING_ADJUST");
  assert.equal(functional.dataType, "Boolean");
  assert.equal("featureMode" in functional, false);
  assert.deepEqual(validateValue(functional, false, true), []);
  const convenienceFamily = store.families.find((family) => family.code === "FAM_CONVENIENCE");
  const convenienceDefinitions = store.references
    .filter((reference) => reference.familyId === convenienceFamily.id)
    .map((reference) =>
      store.definitions.find((definition) => definition.id === reference.featureDefinitionId)
    );
  assert.deepEqual(
    convenienceDefinitions.map((definition) => definition.dataType),
    ["Boolean", "Enumeration", "Decimal", "Boolean", "Boolean"]
  );
  assert.ok(convenienceDefinitions.some((definition) => definition.code === "HEATED_STEERING"));
  assert.ok(convenienceDefinitions.some((definition) => definition.code === "HEATED_SEAT"));
  const wheelFamily = store.families.find((family) => family.code === "FAM_WHEEL_MATERIAL");
  const wheelFeatures = store.references.filter(
    (reference) => reference.familyId === wheelFamily.id
  );
  assert.equal(wheelFeatures.length, 1);
  assert.equal(
    store.definitions.find((definition) => definition.id === wheelFeatures[0].featureDefinitionId)
      .domain.values.length,
    3
  );
  assert.equal("selectionGroups" in store, false);
  assert.deepEqual(
    validateValue(
      store.definitions.find((d) => d.code === "DRIVE_TYPE"),
      "FWD"
    ),
    []
  );
  assert.deepEqual(
    validateValue(
      store.definitions.find((d) => d.code === "PACKAGES"),
      ["OFFROAD_PACKAGE"]
    ),
    []
  );
});

test("constraint AST parses and formats nested AND OR NOT without string-based synchronization", () => {
  const expression =
    'TRIM_LEVEL == "PREMIUM" AND NOT (VEHICLE_REGION == "JAPAN" OR ROOF_RACK == "TYPE_B") => DRIVE_TYPE IN ("AWD", "4WD")';
  const ast = parseConstraintExpression(expression);
  assert.equal(ast.condition.type, "AND");
  assert.equal(ast.actions[0].type, "REQUIRE");
  assert.equal(ast.actions[0].target.type, "IN");
  assert.equal(
    formatConstraintExpression(ast),
    'WHEN TRIM_LEVEL == "PREMIUM" AND NOT (VEHICLE_REGION == "JAPAN" OR ROOF_RACK == "TYPE_B") THEN REQUIRE DRIVE_TYPE IN ("AWD", "4WD")'
  );

  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const samples = createConstraintRuleSamples(features);
  for (const rule of samples)
    assert.deepEqual(parseConstraintExpression(formatConstraintExpression(rule.ast)), rule.ast);
  assert.match(samples[0].expression, /^WHEN .* THEN REQUIRE /);
  assert.match(samples[1].expression, /^WHEN .* THEN EXCLUDE /);
  assert.equal(samples[3].ast.actions.length, 2);
  assert.match(samples[3].expression, / AND REQUIRE /);
  assert.deepEqual(parseConstraintExpression(samples[3].expression), samples[3].ast);

  const migrated = migrateLegacyConstraintRuleAst({
    type: "EXCLUDES",
    when: { type: "EQUALS", feature: "SUNROOF_TYPE", value: "PANORAMIC" },
    then: { type: "NOT_EQUALS", feature: "ROOF_RACK", value: "TYPE_B" }
  });
  assert.equal(migrated.actions[0].type, "EXCLUDE");
  assert.deepEqual(migrated.actions[0].target, {
    type: "EQUALS",
    feature: "ROOF_RACK",
    value: "TYPE_B"
  });
});

test("removing a predicate collapses its parent logical groups", () => {
  const salesRegion = { type: "EQUALS", feature: "SALES_REGION", value: "EUROPE" };
  const emissionStandard = { type: "EQUALS", feature: "EMISSION_STANDARD", value: "EURO6E" };
  const trimLevel = { type: "EQUALS", feature: "TRIM_LEVEL", value: "LUXURY" };
  const condition = {
    type: "AND",
    expressions: [
      salesRegion,
      {
        type: "OR",
        expressions: [emissionStandard, trimLevel]
      }
    ]
  };

  assert.deepEqual(removeConstraintExpressionAtPath(condition, [1, 0]), {
    type: "AND",
    expressions: [salesRegion, trimLevel]
  });
  assert.equal(removeConstraintExpressionAtPath(emissionStandard, []), undefined);
  assert.deepEqual(removeConstraintExpressionAtPath(condition, [4]), condition);
});

test("WYSIWYG condition projection applies De Morgan without changing rule semantics", () => {
  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const expression = {
    type: "AND",
    expressions: [
      { type: "EQUALS", feature: "TRIM_LEVEL", value: "PREMIUM" },
      {
        type: "NOT",
        expression: {
          type: "OR",
          expressions: [
            { type: "EQUALS", feature: "VEHICLE_REGION", value: "JAPAN" },
            { type: "EQUALS", feature: "ROOF_RACK", value: "TYPE_B" }
          ]
        }
      }
    ]
  };
  const projected = normalizeConstraintConditionForDesigner(expression);
  assert.deepEqual(projected, {
    type: "AND",
    expressions: [
      { type: "EQUALS", feature: "TRIM_LEVEL", value: "PREMIUM" },
      { type: "NOT_EQUALS", feature: "VEHICLE_REGION", value: "JAPAN" },
      { type: "NOT_EQUALS", feature: "ROOF_RACK", value: "TYPE_B" }
    ]
  });

  for (const region of ["CHINA", "JAPAN", "EUROPE"]) {
    for (const roofRack of ["TYPE_A", "TYPE_B"]) {
      const values = new Map([
        ["TRIM_LEVEL", "PREMIUM"],
        ["VEHICLE_REGION", region],
        ["ROOF_RACK", roofRack]
      ]);
      const toRule = (condition) => ({
        id: "designer-condition",
        code: "CR-DESIGNER",
        name: "Designer condition",
        description: "",
        status: "Draft",
        expression: "",
        ast: {
          condition,
          actions: [
            {
              type: "REQUIRE",
              target: { type: "IN", feature: "DRIVE_TYPE", value: ["AWD", "4WD"] }
            }
          ]
        },
        blueprint: { positions: {} },
        source: { type: "MANUAL" },
        createdBy: "test",
        modifiedAt: "",
        version: 1
      });

      assert.equal(
        activeConstraintEffects([toRule(expression)], features, values).length,
        activeConstraintEffects([toRule(projected)], features, values).length,
        `condition projection must preserve truth for ${region} / ${roofRack}`
      );
    }
  }
});

test("adding AND and OR clauses follows normal precedence without nesting every click", () => {
  const clause = (feature) => ({ type: "EQUALS", feature, value: true });
  let condition = clause("A");
  condition = appendConstraintPredicate(condition, "AND", clause("B"));
  condition = appendConstraintPredicate(condition, "OR", clause("C"));
  condition = appendConstraintPredicate(condition, "AND", clause("D"));
  condition = appendConstraintPredicate(condition, "OR", clause("E"));
  condition = appendConstraintPredicate(condition, "AND", clause("F"));

  assert.deepEqual(condition, {
    type: "OR",
    expressions: [
      { type: "AND", expressions: [clause("A"), clause("B")] },
      { type: "AND", expressions: [clause("C"), clause("D")] },
      { type: "AND", expressions: [clause("E"), clause("F")] }
    ]
  });
  const ruleExpression = formatConstraintExpression({
    condition,
    actions: [{ type: "REQUIRE", target: clause("RESULT") }]
  });
  assert.deepEqual(parseConstraintExpression(ruleExpression).condition, condition);
});

test("constraint seeds use current context features and respect value domains", () => {
  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const rules = createConstraintRuleSamples(features);
  assert.equal(rules.length, 5);
  assert.deepEqual(
    rules.map((rule) => [rule.id, rule.businessGroupId, rule.ruleType]),
    [
      ["rule-sunroof-interior", "SUV-INTERIOR", "REQUIRE"],
      ["rule-sunroof-roof-rack", "SUV-EXTERIOR", "EXCLUDE"],
      ["rule-awd-battery", "SUV-POWERTRAIN", "RESTRICT"],
      ["rule-winter-kit", "SUV-INTERIOR", "REQUIRE"],
      ["rule-complex-market", "SUV-MARKET", "REQUIRE"]
    ]
  );
  assert.ok(
    rules.every((rule) =>
      store.groups.some(
        (group) => group.id === rule.businessGroupId && group.contextId === "ctx-SUV"
      )
    )
  );
  assert.deepEqual(
    rules.flatMap((rule) => validateConstraintRule(rule, rules, features)),
    []
  );
  assert.equal(rules[0].ast.actions[0].type, "REQUIRE");
  assert.match(rules[0].expression, /SUNROOF_TYPE == "PANORAMIC"/);
  assert.match(rules[0].expression, /INTERIOR_PACKAGE == "PREMIUM"/);
});

test("mock AI returns two complex validated constraint samples for any prompt", () => {
  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const existingRules = createConstraintRuleSamples(features);

  for (const prompt of ["1", "今天天气怎么样？", "请帮我优化轮毂配置"]) {
    const samples = createComplexConstraintAIResponseSamples(prompt);
    assert.equal(samples.length, 2);

    const generatedRules = samples.map((sample) => createConstraintRule(sample.rule));
    assert.deepEqual(
      samples.map((sample) => sample.rule.source.prompt),
      [prompt, prompt]
    );
    assert.ok(generatedRules.every((rule) => rule.ast.condition.type === "AND"));
    assert.ok(generatedRules.every((rule) => rule.ast.actions.length === 2));
    assert.deepEqual(
      generatedRules.flatMap((rule) =>
        validateConstraintRule(rule, [...existingRules, ...generatedRules], features).filter(
          (issue) => issue.severity === "Error"
        )
      ),
      []
    );
  }
});

test("constraint relationships project condition features to action features without self-links", () => {
  const relationships = constraintRelationshipsForRule({
    ast: {
      condition: {
        type: "AND",
        expressions: [
          { type: "EQUALS", feature: "ENGINE", value: "ELECTRIC" },
          { type: "EQUALS", feature: "TRIM", value: "PREMIUM" }
        ]
      },
      actions: [
        { type: "REQUIRE", target: { type: "EQUALS", feature: "BATTERY", value: 80 } },
        { type: "EXCLUDE", target: { type: "EQUALS", feature: "ENGINE", value: "DIESEL" } }
      ]
    }
  });

  assert.deepEqual(relationships, [
    { source: "ENGINE", target: "BATTERY", type: "REQUIRE" },
    { source: "TRIM", target: "BATTERY", type: "REQUIRE" },
    { source: "TRIM", target: "ENGINE", type: "EXCLUDE" }
  ]);
});

test("constraint relationship lanes separate overlapping spans and reuse free tracks", () => {
  const spans = [
    { key: "first", top: 10, bottom: 40, lane: 0 },
    { key: "overlap", top: 20, bottom: 50, lane: 0 },
    { key: "after", top: 60, bottom: 80, lane: 0 }
  ];

  assert.equal(assignConstraintRelationshipLanes(spans), 2);
  assert.deepEqual(
    spans.map(({ lane }) => lane),
    [0, 1, 0]
  );
});

test("constraint preview reports triggered REQUIRE and EXCLUDE conflicts without changing selections", () => {
  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const rules = createConstraintRuleSamples(features).slice(0, 2);
  const conflictingValues = new Map([
    ["SUNROOF_TYPE", "PANORAMIC"],
    ["INTERIOR_PACKAGE", "STANDARD"],
    ["ROOF_RACK", "TYPE_B"]
  ]);
  const conflicts = previewConstraintRules(rules, features, conflictingValues);

  assert.deepEqual(
    conflicts.map((rule) => rule.status),
    ["conflict", "conflict"]
  );
  assert.deepEqual(
    conflicts.map((rule) => rule.actions[0].status),
    ["conflict", "conflict"]
  );
  assert.equal(conflictingValues.get("INTERIOR_PACKAGE"), "STANDARD");

  const activeEffects = activeConstraintEffects(
    rules,
    features,
    new Map([["SUNROOF_TYPE", "PANORAMIC"]])
  );
  assert.deepEqual(
    activeEffects.map((effect) => effect.status),
    ["pending", "satisfied"]
  );
  assert.deepEqual(
    activeEffects.map((effect) => effect.direction),
    ["action", "action"]
  );

  const reverseExclusion = activeConstraintEffects(
    [rules[1]],
    features,
    new Map([["ROOF_RACK", "TYPE_B"]])
  );
  assert.equal(reverseExclusion.length, 1);
  assert.equal(reverseExclusion[0].direction, "condition");
  assert.equal(reverseExclusion[0].status, "satisfied");
  assert.deepEqual(reverseExclusion[0].target, {
    type: "EQUALS",
    feature: "SUNROOF_TYPE",
    value: "PANORAMIC"
  });

  const bidirectionalConflict = activeConstraintEffects(
    [rules[1]],
    features,
    new Map([
      ["SUNROOF_TYPE", "PANORAMIC"],
      ["ROOF_RACK", "TYPE_B"]
    ])
  );
  assert.deepEqual(
    bidirectionalConflict.map((effect) => [effect.direction, effect.status]),
    [
      ["action", "conflict"],
      ["condition", "conflict"]
    ]
  );

  const validValues = new Map([
    ["SUNROOF_TYPE", "PANORAMIC"],
    ["INTERIOR_PACKAGE", "PREMIUM"],
    ["ROOF_RACK", "TYPE_A"]
  ]);
  assert.deepEqual(
    previewConstraintRules(rules, features, validValues).map((rule) => rule.status),
    ["satisfied", "satisfied"]
  );
  assert.deepEqual(
    activeConstraintEffects(rules, features, validValues).map((effect) => effect.status),
    ["satisfied", "satisfied"]
  );
});

test("constraint preview auto-selects unique forced values and clears ambiguous selections", () => {
  const allowed = new Set(["PREMIUM"]);
  assert.equal(reconcileConstrainedSelection("STANDARD", allowed, true), "PREMIUM");
  assert.equal(reconcileConstrainedSelection(undefined, allowed, true), "PREMIUM");
  assert.equal(reconcileConstrainedSelection("PREMIUM", allowed, true), "PREMIUM");
  assert.equal(reconcileConstrainedSelection("STANDARD", new Set(["PREMIUM", "LUXURY"]), true), "");
  assert.deepEqual(reconcileConstrainedSelection(["A", "B", "C"], new Set(["A", "C"]), true), [
    "A",
    "C"
  ]);
  assert.equal(reconcileConstrainedSelection("STANDARD", undefined, true), "STANDARD");
});

test("constraint effects expose the same allowed choices to preview and WYSIWYG forms", () => {
  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const effect = (type, feature, operator, value, direction = "action") => ({
    ruleId: "allowed-values",
    code: "CR-ALLOWED",
    name: "Allowed values",
    description: "",
    type,
    target: { type: operator, feature, value },
    status: "pending",
    direction
  });
  const drive = features.find((feature) => feature.code === "DRIVE_TYPE");
  const roofRack = features.find((feature) => feature.code === "ROOF_RACK");
  const sunroof = features.find((feature) => feature.code === "SUNROOF_TYPE");

  assert.deepEqual(
    [
      ...constraintEffectAllowedValues(effect("REQUIRE", "DRIVE_TYPE", "IN", ["AWD", "4WD"]), drive)
    ],
    ["AWD", "4WD"]
  );
  assert.deepEqual(
    [
      ...constraintEffectAllowedValues(effect("EXCLUDE", "ROOF_RACK", "EQUALS", "TYPE_B"), roofRack)
    ],
    ["TYPE_A"]
  );
  assert.deepEqual(
    [
      ...constraintEffectAllowedValues(
        effect("EXCLUDE", "SUNROOF_TYPE", "EQUALS", "PANORAMIC", "condition"),
        sunroof
      )
    ],
    ["STANDARD"]
  );
});

test("constraint preview keeps missing requirements pending and evaluates numeric restrictions", () => {
  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const rules = createConstraintRuleSamples(features);
  const missingTarget = previewConstraintRules(
    [rules[0]],
    features,
    new Map([["SUNROOF_TYPE", "PANORAMIC"]])
  );
  assert.equal(missingTarget[0].status, "pending");
  assert.equal(missingTarget[0].actions[0].status, "pending");

  const restrictedBattery = previewConstraintRules(
    [rules[2]],
    features,
    new Map([
      ["DRIVE_TYPE", "AWD"],
      ["BATTERY_CAPACITY", "40"]
    ])
  );
  assert.equal(restrictedBattery[0].status, "conflict");
  assert.equal(restrictedBattery[0].actions[0].status, "conflict");
  assert.equal(
    activeConstraintEffects(
      [rules[2]],
      features,
      new Map([
        ["DRIVE_TYPE", "AWD"],
        ["BATTERY_CAPACITY", "40"]
      ])
    )[0].status,
    "conflict"
  );
  const validBattery = previewConstraintRules(
    [rules[2]],
    features,
    new Map([
      ["DRIVE_TYPE", "AWD"],
      ["BATTERY_CAPACITY", "80"]
    ])
  );
  assert.equal(validBattery[0].status, "satisfied");
});

test("constraint preview never auto-applies SET actions", () => {
  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const rule = createConstraintRule({
    id: "preview-set",
    code: "CR-PREVIEW-SET",
    name: "Preview set action",
    ast: {
      condition: { type: "EQUALS", feature: "SUNROOF_TYPE", value: "PANORAMIC" },
      actions: [
        {
          type: "SET",
          target: { type: "EQUALS", feature: "INTERIOR_PACKAGE", value: "PREMIUM" }
        }
      ]
    }
  });
  const values = new Map([
    ["SUNROOF_TYPE", "PANORAMIC"],
    ["INTERIOR_PACKAGE", "STANDARD"]
  ]);
  const [preview] = previewConstraintRules([rule], features, values);

  assert.equal(preview.status, "not-applied");
  assert.equal(preview.actions[0].status, "not-applied");
  assert.equal(values.get("INTERIOR_PACKAGE"), "STANDARD");
});

test("constraint operators follow feature data types and selected action semantics", () => {
  assert.deepEqual(constraintOperatorsFor("Boolean"), ["EQUALS", "NOT_EQUALS"]);
  assert.deepEqual(constraintOperatorsFor("Enumeration"), ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"]);
  assert.deepEqual(constraintOperatorsFor("Integer"), [
    "EQUALS",
    "NOT_EQUALS",
    "GREATER_THAN",
    "GREATER_THAN_OR_EQUAL",
    "LESS_THAN",
    "LESS_THAN_OR_EQUAL"
  ]);
  assert.ok(constraintOperatorsFor("String").includes("ENDS_WITH"));
  assert.deepEqual(constraintOperatorsFor("Integer", "SET"), ["EQUALS"]);
  assert.deepEqual(constraintOperatorsFor("Enumeration", "EXCLUDE"), ["EQUALS", "IN"]);
});

test("constraint validation reports invalid features, operators, values and cycles", () => {
  const store = createSeed();
  const features = contextReferences(store, "ctx-SUV").map((reference) =>
    resolveDefinition(store, reference)
  );
  const rules = createConstraintRuleSamples(features);
  const invalid = createConstraintRule({
    id: "invalid-expression",
    code: "CR-INVALID",
    name: "Invalid expression",
    ast: {
      condition: { type: "GREATER_THAN_OR_EQUAL", feature: "DRIVE_TYPE", value: "AWD" },
      actions: [
        {
          type: "REQUIRE",
          target: { type: "EQUALS", feature: "UNKNOWN_FEATURE", value: "X" }
        }
      ]
    }
  });
  const issues = validateConstraintRule(invalid, rules, features);
  assert.ok(issues.some((issue) => issue.code === "OPERATOR_NOT_SUPPORTED"));
  assert.ok(issues.some((issue) => issue.code === "FEATURE_NOT_FOUND"));
  assert.throws(() => parseConstraintExpression('DRIVE_TYPE == "AWD"'), /WHEN .* THEN/);
  const inactiveFeatures = features.map((feature) =>
    feature.code === "SUNROOF_TYPE" ? { ...feature, active: false } : feature
  );
  assert.ok(
    validateConstraintRule(rules[0], rules, inactiveFeatures).some(
      (issue) => issue.code === "FEATURE_INACTIVE"
    )
  );

  const circular = createConstraintRule({
    id: "circular-rule",
    code: "CR-CYCLE",
    name: "Circular rule",
    ast: {
      condition: { type: "EQUALS", feature: "BATTERY_CAPACITY", value: 80 },
      actions: [
        { type: "REQUIRE", target: { type: "EQUALS", feature: "DRIVE_TYPE", value: "AWD" } }
      ]
    }
  });
  const existing = createConstraintRule({
    id: "reverse-rule",
    code: "CR-REVERSE",
    name: "Reverse rule",
    ast: {
      condition: { type: "EQUALS", feature: "DRIVE_TYPE", value: "AWD" },
      actions: [
        {
          type: "RESTRICT",
          target: { type: "EQUALS", feature: "BATTERY_CAPACITY", value: 80 }
        }
      ]
    }
  });
  assert.ok(
    validateConstraintRule(circular, [existing], features).some(
      (issue) => issue.code === "CIRCULAR_DEPENDENCY"
    )
  );
});

test("constraint sample feature migration is additive and idempotent", () => {
  const store = createSeed();
  const sampleCodes = new Set([
    "SUNROOF_TYPE",
    "INTERIOR_PACKAGE",
    "ROOF_RACK",
    "WINTER_PACKAGE",
    "HEATED_STEERING",
    "HEATED_SEAT"
  ]);
  const removedDefinitionIds = new Set(
    store.definitions
      .filter((definition) => sampleCodes.has(definition.code))
      .map((item) => item.id)
  );
  store.definitions = store.definitions.filter(
    (definition) => !removedDefinitionIds.has(definition.id)
  );
  store.references = store.references.filter(
    (reference) => !removedDefinitionIds.has(reference.featureDefinitionId)
  );
  store.families = store.families.filter(
    (family) => !["FAM_INTERIOR_PACKAGE", "FAM_SUNROOF", "FAM_ROOF_RACK"].includes(family.code)
  );
  const migrated = ensureConstraintSampleFeatures(store);
  assert.ok(
    [...sampleCodes].every((code) => migrated.definitions.some((item) => item.code === code))
  );
  assert.deepEqual(validateStore(migrated), []);
  const repeated = ensureConstraintSampleFeatures(migrated);
  assert.equal(repeated.definitions.length, migrated.definitions.length);
  assert.equal(repeated.references.length, migrated.references.length);
});

function scenarioFeature(code, dataType, values = []) {
  return {
    id: `feature-${code}`,
    code,
    name: code,
    description: "",
    version: 1,
    sourceType: "Local",
    dimension: "Engineering",
    dataType,
    unit: "",
    mandatory: false,
    defaultValue: "",
    minSelections: 0,
    maxSelections: dataType === "Multi Enumeration" ? values.length : 1,
    active: true,
    domain: {
      values: values.map((value, index) => ({
        id: `${code}-${value}`,
        code: value,
        value,
        description: "",
        sort: index,
        defaultValue: false,
        active: true
      }))
    },
    modified: "2026-01-01"
  };
}

function scenarioRule(id, condition, actions) {
  return createConstraintRule({ id, code: id, name: id, ast: { condition, actions } });
}

test("single-select equality conditions conflict under AND but remain valid under OR", () => {
  const features = [
    scenarioFeature("WHEEL_SIZE", "Enumeration", ["18", "19", "20", "21"]),
    scenarioFeature("PAINT", "Enumeration", ["RED", "BLUE"])
  ];
  const action = {
    type: "REQUIRE",
    target: { type: "EQUALS", feature: "PAINT", value: "RED" }
  };
  const wheelSize = (value) => ({ type: "EQUALS", feature: "WHEEL_SIZE", value });
  const conflict = scenarioRule(
    "wheel-size-and-conflict",
    { type: "AND", expressions: [wheelSize("18"), wheelSize("19")] },
    [action]
  );
  assert.ok(
    validateConstraintRule(conflict, [], features).some(
      (issue) => issue.code === "CONTRADICTORY_SINGLE_SELECT_AND" && issue.feature === "WHEEL_SIZE"
    )
  );

  const alternatives = scenarioRule(
    "wheel-size-or-alternatives",
    { type: "OR", expressions: [wheelSize("18"), wheelSize("19")] },
    [action]
  );
  assert.ok(
    !validateConstraintRule(alternatives, [], features).some(
      (issue) => issue.code === "CONTRADICTORY_SINGLE_SELECT_AND"
    )
  );

  const independentConditions = scenarioRule(
    "independent-and-conditions",
    {
      type: "AND",
      expressions: [wheelSize("18"), { type: "EQUALS", feature: "PAINT", value: "RED" }]
    },
    [action]
  );
  assert.ok(
    !validateConstraintRule(independentConditions, [], features).some(
      (issue) => issue.code === "CONTRADICTORY_SINGLE_SELECT_AND"
    )
  );
});

test("single-select trigger values cannot contradict result actions", () => {
  const features = [
    scenarioFeature("WHEEL_SIZE", "Enumeration", ["18", "19", "20", "21"]),
    scenarioFeature("WHEEL_MATERIAL", "Enumeration", ["WHEEL_AL", "WHEEL_STEEL"])
  ];
  const condition = {
    type: "AND",
    expressions: [
      { type: "EQUALS", feature: "WHEEL_SIZE", value: "18" },
      { type: "EQUALS", feature: "WHEEL_MATERIAL", value: "WHEEL_AL" }
    ]
  };
  const conflictingRequirement = scenarioRule("wheel-material-require", condition, [
    {
      type: "REQUIRE",
      target: { type: "EQUALS", feature: "WHEEL_MATERIAL", value: "WHEEL_STEEL" }
    }
  ]);
  assert.ok(
    validateConstraintRule(conflictingRequirement, [], features).some(
      (issue) => issue.code === "CONDITION_ACTION_CONFLICT" && issue.feature === "WHEEL_MATERIAL"
    )
  );

  const conflictingExclusion = scenarioRule("wheel-material-exclude", condition, [
    {
      type: "EXCLUDE",
      target: { type: "EQUALS", feature: "WHEEL_MATERIAL", value: "WHEEL_AL" }
    }
  ]);
  assert.ok(
    validateConstraintRule(conflictingExclusion, [], features).some(
      (issue) => issue.code === "CONDITION_ACTION_CONFLICT"
    )
  );

  const compatibleRequirement = scenarioRule("wheel-material-compatible", condition, [
    {
      type: "REQUIRE",
      target: { type: "EQUALS", feature: "WHEEL_MATERIAL", value: "WHEEL_AL" }
    }
  ]);
  assert.ok(
    !validateConstraintRule(compatibleRequirement, [], features).some(
      (issue) => issue.code === "CONDITION_ACTION_CONFLICT"
    )
  );

  const conflictingActions = scenarioRule(
    "wheel-material-actions",
    {
      type: "EQUALS",
      feature: "WHEEL_SIZE",
      value: "18"
    },
    [
      {
        type: "REQUIRE",
        target: { type: "EQUALS", feature: "WHEEL_MATERIAL", value: "WHEEL_AL" }
      },
      {
        type: "RESTRICT",
        target: { type: "EQUALS", feature: "WHEEL_MATERIAL", value: "WHEEL_STEEL" }
      }
    ]
  );
  assert.ok(
    validateConstraintRule(conflictingActions, [], features).some(
      (issue) =>
        issue.code === "CONTRADICTORY_SINGLE_SELECT_ACTIONS" && issue.feature === "WHEEL_MATERIAL"
    )
  );
});

test("extended constraint actions and derivations round-trip through expressions", () => {
  const ast = {
    condition: { type: "GREATER_THAN", feature: "FLOORS", value: 20 },
    actions: [
      {
        type: "DERIVE",
        target: { type: "EQUALS", feature: "POWER", value: "" },
        derivation: {
          kind: "CALCULATE",
          formula: {
            operands: [
              { kind: "FEATURE", feature: "LOAD" },
              { kind: "FEATURE", feature: "SPEED" },
              { kind: "FEATURE", feature: "EFFICIENCY" }
            ],
            operators: ["MULTIPLY", "DIVIDE"],
            rounding: { mode: "ROUND", digits: 2 },
            conversion: { factor: 0.001, fromUnit: "W", toUnit: "kW" }
          }
        }
      },
      {
        type: "DERIVE",
        target: { type: "EQUALS", feature: "MOTOR", value: "" },
        derivation: {
          kind: "MAP",
          source: "LOAD",
          rows: [
            { minimum: 0, maximum: 500, value: "A" },
            { minimum: 501, maximum: 1000, value: "B" }
          ]
        }
      },
      {
        type: "RESTRICT",
        target: { type: "COUNT_AT_MOST", feature: "PACKS", value: 3 }
      },
      { type: "DEFAULT", target: { type: "EQUALS", feature: "SPEED", value: 1.75 } },
      { type: "RECOMMEND", target: { type: "EQUALS", feature: "MOTOR", value: "A" } },
      { type: "ADD", target: { type: "EQUALS", feature: "PACKS", value: "BRAKE" } },
      {
        type: "RESTRICT",
        target: { type: "EQUALS", feature: "POWER", value: "" },
        derivation: {
          kind: "LINK",
          formula: { operands: [{ kind: "FEATURE", feature: "LOAD" }], operators: [] },
          range: { minimumOffset: 100, maximumOffset: 200 }
        }
      }
    ]
  };
  assert.deepEqual(parseConstraintExpression(formatConstraintExpression(ast)), ast);
  assert.equal(isConstraintRuleAst(ast), true);
  const invalidShape = structuredClone(ast);
  invalidShape.actions[0].derivation.formula.operators = ["UNKNOWN"];
  assert.equal(isConstraintRuleAst(invalidShape), false);
  const unset = {
    condition: { type: "IS_UNSET", feature: "SPEED", value: true },
    actions: [{ type: "DEFAULT", target: { type: "EQUALS", feature: "SPEED", value: 1.75 } }]
  };
  assert.deepEqual(parseConstraintExpression(formatConstraintExpression(unset)), unset);
  const always = {
    condition: { type: "ALWAYS", feature: "PACKS", value: true },
    actions: [{ type: "RESTRICT", target: { type: "COUNT_AT_MOST", feature: "PACKS", value: 2 } }]
  };
  assert.deepEqual(parseConstraintExpression(formatConstraintExpression(always)), always);
});

test("extended validation checks referenced features, overlapping mappings and quantity bounds", () => {
  const features = [
    scenarioFeature("LOAD", "Decimal"),
    scenarioFeature("POWER", "Decimal"),
    scenarioFeature("MOTOR", "Enumeration", ["A", "B"]),
    scenarioFeature("PACKS", "Multi Enumeration", ["BRAKE", "AUDIO"])
  ];
  const condition = { type: "GREATER_THAN", feature: "LOAD", value: 20 };
  const badMapping = scenarioRule("MAP", condition, [
    {
      type: "DERIVE",
      target: { type: "EQUALS", feature: "MOTOR", value: "" },
      derivation: {
        kind: "MAP",
        source: "LOAD",
        rows: [
          { minimum: 0, maximum: 500, value: "A" },
          { minimum: 500, maximum: 1000, value: "B" }
        ]
      }
    }
  ]);
  assert.ok(
    validateConstraintRule(badMapping, [], features).some((issue) => issue.code === "MAP_OVERLAP")
  );
  const badFormula = scenarioRule("FORMULA", condition, [
    {
      type: "DERIVE",
      target: { type: "EQUALS", feature: "POWER", value: "" },
      derivation: {
        kind: "CALCULATE",
        formula: { operands: [{ kind: "FEATURE", feature: "UNKNOWN" }], operators: [] }
      }
    }
  ]);
  assert.ok(
    validateConstraintRule(badFormula, [], features).some(
      (issue) => issue.code === "FEATURE_NOT_FOUND"
    )
  );
  const quantity = scenarioRule("COUNT", condition, [
    { type: "RESTRICT", target: { type: "COUNT_AT_MOST", feature: "PACKS", value: -1 } }
  ]);
  assert.ok(
    validateConstraintRule(quantity, [], features).some((issue) => issue.code === "INVALID_COUNT")
  );
  const sameFeatureExclusion = scenarioRule(
    "SAME",
    { type: "IN", feature: "PACKS", value: ["BRAKE"] },
    [{ type: "EXCLUDE", target: { type: "EQUALS", feature: "PACKS", value: "AUDIO" } }]
  );
  assert.ok(
    !validateConstraintRule(sameFeatureExclusion, [], features).some(
      (issue) => issue.code === "CIRCULAR_DEPENDENCY"
    )
  );
  assert.equal(
    previewConstraintRules(
      [sameFeatureExclusion],
      features,
      new Map([["PACKS", ["BRAKE", "AUDIO"]]])
    )[0].status,
    "conflict"
  );
  const unconditionalCount = scenarioRule(
    "ALWAYS_COUNT",
    { type: "ALWAYS", feature: "PACKS", value: true },
    [{ type: "RESTRICT", target: { type: "COUNT_AT_MOST", feature: "PACKS", value: 1 } }]
  );
  assert.deepEqual(validateConstraintRule(unconditionalCount, [], features), []);
  assert.equal(
    previewConstraintRules([unconditionalCount], features, new Map([["PACKS", []]]))[0].status,
    "satisfied"
  );
  assert.equal(
    previewConstraintRules(
      [unconditionalCount],
      features,
      new Map([["PACKS", ["BRAKE", "AUDIO"]]])
    )[0].status,
    "conflict"
  );
});

test("local simulation applies automatic actions but leaves recommendations optional", () => {
  const features = [
    scenarioFeature("FLOORS", "Integer"),
    scenarioFeature("SPEED", "Decimal"),
    scenarioFeature("PACKS", "Multi Enumeration", ["BRAKE", "AUDIO"]),
    scenarioFeature("MOTOR", "Enumeration", ["A", "B"])
  ];
  const condition = { type: "GREATER_THAN", feature: "FLOORS", value: 20 };
  const rules = [
    scenarioRule("AUTO", condition, [
      { type: "ADD", target: { type: "EQUALS", feature: "PACKS", value: "BRAKE" } },
      { type: "RECOMMEND", target: { type: "EQUALS", feature: "MOTOR", value: "B" } }
    ])
  ];
  const input = new Map([
    ["FLOORS", 25],
    ["PACKS", ["AUDIO"]],
    ["MOTOR", "A"]
  ]);
  const result = simulateConstraintActions(rules, features, input);
  assert.equal(result.values.has("SPEED"), false);
  assert.deepEqual(result.values.get("PACKS"), ["AUDIO", "BRAKE"]);
  assert.equal(result.values.get("MOTOR"), "A");
  assert.deepEqual(
    result.recommendations.map((entry) => [entry.feature, entry.value]),
    [["MOTOR", "B"]]
  );
  assert.ok(result.changes.every((change) => change.ruleId === "AUTO"));
  assert.equal(input.has("SPEED"), false);
  assert.deepEqual(input.get("PACKS"), ["AUDIO"]);
  const setPacks = scenarioRule("SET_PACKS", condition, [
    { type: "SET", target: { type: "EQUALS", feature: "PACKS", value: ["BRAKE", "AUDIO"] } }
  ]);
  assert.deepEqual(validateConstraintRule(setPacks, [], features), []);
  assert.deepEqual(
    parseConstraintExpression(formatConstraintExpression(setPacks.ast)),
    setPacks.ast
  );
  assert.deepEqual(simulateConstraintActions([setPacks], features, input).values.get("PACKS"), [
    "BRAKE",
    "AUDIO"
  ]);
  const forced = scenarioRule("FORCED", condition, [
    { type: "SET", target: { type: "EQUALS", feature: "SPEED", value: 2 } }
  ]);
  assert.equal(
    simulateConstraintActions([...rules, forced], features, input).values.get("SPEED"),
    2
  );
  const conflicting = scenarioRule("OTHER", condition, [
    { type: "SET", target: { type: "EQUALS", feature: "SPEED", value: 2.5 } }
  ]);
  const conflictResult = simulateConstraintActions([forced, conflicting], features, input);
  assert.equal(conflictResult.values.has("SPEED"), false);
  assert.deepEqual(new Set(conflictResult.conflicts[0].ruleIds), new Set(["FORCED", "OTHER"]));
  const delayedConflict = scenarioRule("DELAYED", { type: "EQUALS", feature: "SPEED", value: 2 }, [
    { type: "SET", target: { type: "EQUALS", feature: "SPEED", value: 2.5 } }
  ]);
  const unstable = simulateConstraintActions([forced, delayedConflict], features, input);
  assert.equal(unstable.values.has("SPEED"), false);
  assert.ok(unstable.issues.some((issue) => issue.code === "AUTOMATIC_CYCLE"));
  assert.ok(
    validateConstraintRule(delayedConflict, [], features).some(
      (issue) => issue.code === "CIRCULAR_DEPENDENCY"
    )
  );
});

test("legacy default constraint actions remain readable but are rejected and never executed", () => {
  const features = [scenarioFeature("FLOORS", "Integer"), scenarioFeature("SPEED", "Decimal")];
  const rule = scenarioRule("LEGACY_DEFAULT", { type: "ALWAYS", feature: "FLOORS", value: true }, [
    { type: "DEFAULT", target: { type: "EQUALS", feature: "SPEED", value: 1.75 } }
  ]);
  assert.equal(hasLegacyDefaultConstraintAction(rule), true);
  assert.equal(isConstraintRuleAst(rule.ast), true);
  assert.deepEqual(parseConstraintExpression(formatConstraintExpression(rule.ast)), rule.ast);
  assert.ok(
    validateConstraintRule(rule, [], features).some(
      (issue) => issue.code === "DEFAULT_ACTION_DEPRECATED"
    )
  );
  const input = new Map([["FLOORS", 25]]);
  const result = simulateConstraintActions([rule], features, input);
  assert.equal(result.values.has("SPEED"), false);
  assert.equal(previewConstraintRules([rule], features, input)[0].actions[0].status, "not-applied");
});

test("local simulation evaluates formulas and maps, and does not apply conflicting values", () => {
  const features = [
    scenarioFeature("LOAD", "Decimal"),
    scenarioFeature("SPEED", "Decimal"),
    scenarioFeature("EFFICIENCY", "Decimal"),
    scenarioFeature("POWER", "Decimal"),
    scenarioFeature("MOTOR", "Enumeration", ["A", "B"])
  ];
  const condition = { type: "GREATER_THAN", feature: "LOAD", value: 0 };
  const rules = [
    scenarioRule("CALC", condition, [
      {
        type: "DERIVE",
        target: { type: "EQUALS", feature: "POWER", value: "" },
        derivation: {
          kind: "CALCULATE",
          formula: {
            operands: [
              { kind: "FEATURE", feature: "LOAD" },
              { kind: "FEATURE", feature: "SPEED" },
              { kind: "FEATURE", feature: "EFFICIENCY" }
            ],
            operators: ["MULTIPLY", "DIVIDE"]
          }
        }
      },
      {
        type: "DERIVE",
        target: { type: "EQUALS", feature: "MOTOR", value: "" },
        derivation: {
          kind: "MAP",
          source: "LOAD",
          rows: [
            { minimum: 0, maximum: 500, value: "A" },
            { minimum: 501, maximum: 1000, value: "B" }
          ]
        }
      }
    ])
  ];
  const input = new Map([
    ["LOAD", 600],
    ["SPEED", 2],
    ["EFFICIENCY", 0.8]
  ]);
  const result = simulateConstraintActions(rules, features, input);
  assert.equal(result.values.get("POWER"), 1500);
  assert.equal(result.values.get("MOTOR"), "B");
  const linkedRange = scenarioRule("LINK_RANGE", condition, [
    {
      type: "RESTRICT",
      target: { type: "EQUALS", feature: "POWER", value: "" },
      derivation: {
        kind: "LINK",
        formula: { operands: [{ kind: "FEATURE", feature: "LOAD" }], operators: [] },
        range: { minimumOffset: 100, maximumOffset: 200 }
      }
    }
  ]);
  assert.deepEqual(validateConstraintRule(linkedRange, [], features), []);
  assert.equal(
    previewConstraintRules([linkedRange], features, new Map([...input, ["POWER", 750]]))[0].status,
    "satisfied"
  );
  assert.equal(
    previewConstraintRules([linkedRange], features, new Map([...input, ["POWER", 900]]))[0].status,
    "conflict"
  );
  const rounded = scenarioRule("ROUND", condition, [
    {
      type: "DERIVE",
      target: { type: "EQUALS", feature: "POWER", value: "" },
      derivation: {
        kind: "CALCULATE",
        formula: {
          operands: [{ kind: "VALUE", value: -1.5 }],
          operators: [],
          rounding: { mode: "ROUND", digits: 0 }
        }
      }
    }
  ]);
  assert.equal(simulateConstraintActions([rounded], features, input).values.get("POWER"), -2);
  const divideByZero = simulateConstraintActions(
    rules,
    features,
    new Map([...input, ["EFFICIENCY", 0]])
  );
  assert.equal(divideByZero.values.has("POWER"), false);
  assert.ok(divideByZero.issues.some((issue) => issue.code === "DIVISION_BY_ZERO"));
  const noMapping = simulateConstraintActions(rules, features, new Map([...input, ["LOAD", 2000]]));
  assert.equal(noMapping.values.has("MOTOR"), false);
  assert.ok(noMapping.issues.some((issue) => issue.code === "MAP_NO_MATCH"));

  const requireA = scenarioRule("REQUIRE_A", condition, [
    { type: "REQUIRE", target: { type: "EQUALS", feature: "MOTOR", value: "A" } }
  ]);
  const excludeA = scenarioRule("EXCLUDE_A", condition, [
    { type: "EXCLUDE", target: { type: "EQUALS", feature: "MOTOR", value: "A" } }
  ]);
  const conflicts = detectConstraintConflicts([requireA, excludeA], features, input);
  assert.deepEqual(new Set(conflicts[0].ruleIds), new Set(["REQUIRE_A", "EXCLUDE_A"]));
});

test("multi-select requirements preserve other choices and identify only conflicting rules", () => {
  const features = [
    scenarioFeature("FLOORS", "Integer"),
    scenarioFeature("PACKS", "Multi Enumeration", ["BRAKE", "AUDIO", "COMFORT"])
  ];
  const condition = { type: "GREATER_THAN", feature: "FLOORS", value: 10 };
  const requireBrake = scenarioRule("BRAKE_REQUIRED", condition, [
    { type: "REQUIRE", target: { type: "EQUALS", feature: "PACKS", value: "BRAKE" } }
  ]);
  const requireAudio = scenarioRule("AUDIO_REQUIRED", condition, [
    { type: "REQUIRE", target: { type: "EQUALS", feature: "PACKS", value: "AUDIO" } }
  ]);
  const forbidBrake = scenarioRule("BRAKE_FORBIDDEN", condition, [
    { type: "EXCLUDE", target: { type: "EQUALS", feature: "PACKS", value: "BRAKE" } }
  ]);
  const input = new Map([
    ["FLOORS", 20],
    ["PACKS", ["BRAKE", "AUDIO"]]
  ]);
  const effects = activeConstraintEffects([requireBrake, requireAudio], features, input);
  assert.ok(effects.every((effect) => effect.status === "satisfied"));
  assert.equal(constraintEffectAllowedValues(effects[0], features[1]), undefined);
  assert.deepEqual(detectConstraintConflicts([requireBrake, requireAudio], features, input), []);
  const conflicts = detectConstraintConflicts(
    [requireBrake, requireAudio, forbidBrake],
    features,
    input
  );
  assert.deepEqual(new Set(conflicts[0].ruleIds), new Set(["BRAKE_REQUIRED", "BRAKE_FORBIDDEN"]));
  const addBrake = scenarioRule("ADD_BRAKE", condition, [
    { type: "ADD", target: { type: "EQUALS", feature: "PACKS", value: "BRAKE" } }
  ]);
  const partial = simulateConstraintActions(
    [requireAudio, addBrake],
    features,
    new Map([
      ["FLOORS", 20],
      ["PACKS", []]
    ])
  );
  assert.deepEqual(partial.values.get("PACKS"), ["BRAKE"]);
  assert.deepEqual(partial.conflicts, []);
  const maxOne = scenarioRule("MAX_ONE", condition, [
    { type: "RESTRICT", target: { type: "COUNT_AT_MOST", feature: "PACKS", value: 1 } }
  ]);
  assert.equal(
    constraintMaximumSelections(activeConstraintEffects([maxOne], features, input), "PACKS"),
    1
  );
  const countConflict = detectConstraintConflicts(
    [requireBrake, requireAudio, maxOne],
    features,
    input
  );
  assert.deepEqual(
    new Set(countConflict[0].ruleIds),
    new Set(["BRAKE_REQUIRED", "AUDIO_REQUIRED", "MAX_ONE"])
  );

  const restrictChoices = scenarioRule("CHOICES", condition, [
    { type: "RESTRICT", target: { type: "IN", feature: "PACKS", value: ["BRAKE", "AUDIO"] } }
  ]);
  assert.equal(
    previewConstraintRules(
      [restrictChoices],
      features,
      new Map([
        ["FLOORS", 20],
        ["PACKS", ["BRAKE", "COMFORT"]]
      ])
    )[0].status,
    "conflict"
  );
});

test("value mappings support active enumeration values without overlapping matches", () => {
  const features = [
    scenarioFeature("REGION", "Enumeration", ["CN", "JP"]),
    scenarioFeature("STEERING", "Enumeration", ["LEFT", "RIGHT"])
  ];
  const rule = scenarioRule("REGION_MAP", { type: "ALWAYS", feature: "REGION", value: true }, [
    {
      type: "DERIVE",
      target: { type: "EQUALS", feature: "STEERING", value: "" },
      derivation: {
        kind: "MAP",
        source: "REGION",
        rows: [
          { match: "CN", value: "LEFT" },
          { match: "JP", value: "RIGHT" }
        ]
      }
    }
  ]);
  assert.deepEqual(validateConstraintRule(rule, [], features), []);
  assert.deepEqual(parseConstraintExpression(formatConstraintExpression(rule.ast)), rule.ast);
  assert.deepEqual(constraintRelationshipsForRule(rule), [
    { source: "REGION", target: "STEERING", type: "DERIVE" }
  ]);
  assert.equal(
    simulateConstraintActions([rule], features, new Map([["REGION", "JP"]])).values.get("STEERING"),
    "RIGHT"
  );
  const inactive = features.map((feature) =>
    feature.code === "REGION" ? { ...feature, active: false } : feature
  );
  assert.equal(
    simulateConstraintActions([rule], inactive, new Map([["REGION", "JP"]])).values.has("STEERING"),
    false
  );
  const duplicate = structuredClone(rule);
  duplicate.ast.actions[0].derivation.rows[1].match = "CN";
  assert.ok(
    validateConstraintRule(duplicate, [], features).some((issue) => issue.code === "MAP_OVERLAP")
  );
});

test("date range conflicts identify their actual rule sources", () => {
  const features = [scenarioFeature("ENABLED", "Boolean"), scenarioFeature("DELIVERY", "Date")];
  const condition = { type: "EQUALS", feature: "ENABLED", value: true };
  const after = scenarioRule("AFTER", condition, [
    {
      type: "RESTRICT",
      target: { type: "GREATER_THAN_OR_EQUAL", feature: "DELIVERY", value: "2026-03-01" }
    }
  ]);
  const before = scenarioRule("BEFORE", condition, [
    {
      type: "RESTRICT",
      target: { type: "LESS_THAN_OR_EQUAL", feature: "DELIVERY", value: "2026-02-01" }
    }
  ]);
  const input = new Map([["ENABLED", true]]);
  const conflicts = detectConstraintConflicts([after, before], features, input);
  assert.deepEqual(new Set(conflicts[0].ruleIds), new Set(["AFTER", "BEFORE"]));
});

test("conditional ranges enforce their own step from the lower bound", () => {
  const features = [scenarioFeature("FLOORS", "Integer"), scenarioFeature("SPEED", "Decimal")];
  const rule = scenarioRule("SPEED_RANGE", { type: "GREATER_THAN", feature: "FLOORS", value: 20 }, [
    {
      type: "RESTRICT",
      target: {
        type: "AND",
        expressions: [
          { type: "GREATER_THAN_OR_EQUAL", feature: "SPEED", value: 1.75 },
          { type: "LESS_THAN_OR_EQUAL", feature: "SPEED", value: 2.5 },
          { type: "STEP", feature: "SPEED", value: [1.75, 0.25] }
        ]
      }
    }
  ]);
  assert.deepEqual(validateConstraintRule(rule, [], features), []);
  assert.deepEqual(parseConstraintExpression(formatConstraintExpression(rule.ast)), rule.ast);
  assert.equal(
    previewConstraintRules(
      [rule],
      features,
      new Map([
        ["FLOORS", 25],
        ["SPEED", 2]
      ])
    )[0].status,
    "satisfied"
  );
  assert.equal(
    previewConstraintRules(
      [rule],
      features,
      new Map([
        ["FLOORS", 25],
        ["SPEED", 2.1]
      ])
    )[0].status,
    "conflict"
  );
  const invalid = structuredClone(rule);
  invalid.ast.actions[0].target.expressions[2].value[1] = 0;
  assert.ok(
    validateConstraintRule(invalid, [], features).some((issue) => issue.code === "INVALID_STEP")
  );
});
