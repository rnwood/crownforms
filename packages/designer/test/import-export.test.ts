import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convertToForm, getCaseAutomationConfig } from "@crownforms/core";
import { createInitialFlow, parseImportedTree, parseImportedTreeWithIssues } from "../src";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("designer JSON import of vendor exports", () => {
  it("accepts designer trees without conversion issues", () => {
    const tree = {
      root: { formName: "Existing tree", sections: [{ name: "One", fields: [] }] },
      subforms: {},
    };
    const parsed = parseImportedTreeWithIssues(JSON.stringify(tree), "existing.json");
    expect(parsed.sourceFormat).toBe("designer-tree");
    expect(parsed.issues).toEqual([]);
    expect(parsed.tree.root.formName).toBe("Existing tree");
  });

  it("converts SurveyJS exports into a designer tree with preserved warnings", () => {
    const survey = {
      title: "Resident feedback",
      pages: [
        {
          name: "page1",
          title: "Details",
          elements: [
            { type: "text", name: "fullName", title: "Full name", isRequired: true },
            { type: "rating", name: "score", title: "Satisfaction", rateMin: 1, rateMax: 5 },
            { type: "futureWidget", name: "future", title: "Future" },
          ],
        },
      ],
    };
    const parsed = parseImportedTreeWithIssues(JSON.stringify(survey), "survey.json");
    expect(parsed.sourceFormat).toBe("surveyjs");
    expect(parsed.tree.root.formName).toContain("Resident feedback");
    const fields = parsed.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(fields.map((field) => field.props?.label)).toEqual(expect.arrayContaining(["Full name", "Satisfaction", "Future"]));
    expect(parsed.issues.some((issue) => issue.code === "surveyjs-question-unsupported")).toBe(true);
    expect(parseImportedTree(JSON.stringify(survey), "survey.json").root.sections.length).toBeGreaterThan(0);
  });

  it("converts WordPress plugin exports and JSON Schema forms", () => {
    const wpforms = {
      id: 42,
      fields: [
        { id: 1, type: "text", label: "Full name", required: 1 },
        { id: 2, type: "email", label: "Email" },
        { id: 3, type: "payment-single", label: "Fee", payment_amount: "12.50", currency: "GBP" },
      ],
      settings: { form_title: "WPForm service", confirmation_message: "<p>Thanks</p>" },
    };
    const wp = parseImportedTreeWithIssues(JSON.stringify(wpforms), "wpforms.json");
    expect(wp.sourceFormat).toBe("wpforms");
    const wpFields = wp.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(wpFields.length).toBeGreaterThanOrEqual(3);

    const jsonSchema = {
      schema: {
        type: "object",
        title: "Schema form",
        properties: {
          name: { type: "string", title: "Name" },
          colour: { type: "string", title: "Colour", enum: ["red", "blue"] },
        },
      },
    };
    const schemaParsed = parseImportedTreeWithIssues(JSON.stringify(jsonSchema), "schema.json");
    expect(schemaParsed.sourceFormat).toBe("jsonforms");
    expect(schemaParsed.tree.root.sections.flatMap((section) => section.fields ?? []).length).toBe(2);
  });

  it("converts Qualtrics QSF and SurveyMonkey details exports into designer trees with issues", () => {
    const qsf = [
      {
        SurveyEntry: { SurveyID: "SV_9", SurveyName: "Qualtrics service", SurveyDescription: "Desc" },
        SurveyElements: [
          {
            Element: "BL",
            Payload: {
              Blocks: [
                {
                  ID: "BL_1",
                  Description: "Page one",
                  BlockElements: [{ Type: "Question", QuestionID: "QID1" }],
                },
              ],
            },
          },
          {
            Element: "SQ",
            PrimaryAttribute: "QID1",
            Payload: {
              QuestionType: "TE",
              QuestionText: "Your name",
              DataExportTag: "yourName",
              Validation: { Settings: { ForceResponse: "ON" } },
            },
          },
        ],
      },
    ];
    const qualtrics = parseImportedTreeWithIssues(JSON.stringify(qsf), "survey.qsf.json");
    expect(qualtrics.sourceFormat).toBe("qualtrics");
    expect(qualtrics.tree.root.formName).toContain("Qualtrics service");
    expect(qualtrics.tree.root.sections.flatMap((section) => section.fields ?? []).length).toBe(1);

    const monkey = {
      id: "sm-1",
      title: "SurveyMonkey service",
      pages: [
        {
          id: "p1",
          title: "Page one",
          questions: [
            {
              id: "1",
              family: "single_choice",
              headings: [{ heading: "Choose one" }],
              answers: [{ id: "a", text: "Alpha" }, { id: "b", text: "Beta" }],
            },
            {
              id: "2",
              family: "future_family",
              headings: [{ heading: "Future" }],
            },
          ],
        },
      ],
    };
    const surveyMonkey = parseImportedTreeWithIssues(JSON.stringify(monkey), "survey.json");
    expect(surveyMonkey.sourceFormat).toBe("surveymonkey");
    expect(surveyMonkey.tree.root.formName).toContain("SurveyMonkey service");
    const fields = surveyMonkey.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(fields.map((field) => field.props?.label)).toEqual(expect.arrayContaining(["Choose one", "Future"]));
    expect(surveyMonkey.issues.some((issue) => issue.code === "surveymonkey-question-family-unmapped")).toBe(true);
  });

  it("imports XLSForm JSON sheets and ODK XForm XML into designer trees", () => {
    const sheets = {
      survey: [
        { type: "text", name: "fullName", label: "Full name", required: "yes" },
        { type: "select_one yesno", name: "consent", label: "Do you consent?" },
      ],
      choices: [
        { list_name: "yesno", name: "yes", label: "Yes" },
        { list_name: "yesno", name: "no", label: "No" },
      ],
      settings: { form_title: "XLSForm service", form_id: "xlsform-service", version: "1" },
    };
    const fromJson = parseImportedTreeWithIssues(JSON.stringify(sheets), "xlsform.json");
    expect(fromJson.sourceFormat).toBe("xlsform");
    expect(fromJson.tree.root.formName).toContain("XLSForm service");
    const jsonFields = fromJson.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(jsonFields.map((field) => field.props?.label)).toEqual(expect.arrayContaining(["Full name", "Do you consent?"]));

    const xml = `<h:html xmlns:h="http://www.w3.org/1999/xhtml" xmlns="http://www.w3.org/2002/xforms"><h:head><h:title>XForm service</h:title><model><instance><data id="xform-service"><name/></data></instance><bind nodeset="/data/name" type="string" required="true()"/></model></h:head><h:body><input ref="/data/name"><label>Your name</label></input></h:body></h:html>`;
    expect(() => parseImportedTreeWithIssues(xml, "form.xml")).not.toThrow();
    const fromXml = parseImportedTreeWithIssues(xml, "form.xml");
    expect(fromXml.sourceFormat).toBe("xlsform");
    expect(fromXml.tree.root.formName).toContain("XForm service");
    expect(fromXml.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label)).toContain("Your name");
  });

  it("imports Formbricks surveys and LimeSurvey .lss XML into designer trees with issues", () => {
    const formbricks = {
      id: "fb-designer",
      name: "Formbricks service",
      questions: [
        { id: "q1", type: "openText", headline: { default: "Your name" }, required: true },
        { id: "q2", type: "multipleChoiceSingle", headline: { default: "Pick one" }, choices: [{ id: "a", label: { default: "Alpha" } }] },
        { id: "q3", type: "futureWidget", headline: { default: "Future" } },
      ],
      triggers: [{ event: "code" }],
    };
    const fb = parseImportedTreeWithIssues(JSON.stringify(formbricks), "survey.formbricks.json");
    expect(fb.sourceFormat).toBe("formbricks");
    expect(fb.tree.root.formName).toContain("Formbricks service");
    const fbFields = fb.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(fbFields.map((field) => field.props?.label)).toEqual(expect.arrayContaining(["Your name", "Pick one", "Future"]));
    expect(fb.issues.some((issue) => issue.code === "formbricks-triggers-preserved")).toBe(true);

    const lss = `<?xml version="1.0" encoding="UTF-8"?>
<document>
  <LimeSurveyDocType>Survey</LimeSurveyDocType>
  <surveys><rows><row><sid>99</sid><lang>en</lang></row></rows></surveys>
  <surveys_languagesettings><rows><row><surveyls_language>en</surveyls_language><surveyls_title>LimeSurvey designer service</surveyls_title><surveyls_description><![CDATA[<p>Desc</p>]]></surveyls_description></row></rows></surveys_languagesettings>
  <groups><rows><row><gid>1</gid><group_name>Group one</group_name><group_order>1</group_order><language>en</language></row></rows></groups>
  <questions><rows>
    <row><qid>10</qid><parent_qid>0</parent_qid><gid>1</gid><type>S</type><title>Q1</title><question><![CDATA[Your name]]></question><mandatory>Y</mandatory><question_order>1</question_order><language>en</language><relevance>1</relevance></row>
    <row><qid>11</qid><parent_qid>0</parent_qid><gid>1</gid><type>Y</type><title>Q2</title><question><![CDATA[Continue?]]></question><mandatory>N</mandatory><question_order>2</question_order><language>en</language><relevance>Q1 != ''</relevance></row>
    <row><qid>12</qid><parent_qid>0</parent_qid><gid>1</gid><type>Z</type><title>Q3</title><question><![CDATA[Future]]></question><mandatory>N</mandatory><question_order>3</question_order><language>en</language><relevance>1</relevance></row>
  </rows></questions>
  <answers><rows></rows></answers>
</document>`;
    const limesurvey = parseImportedTreeWithIssues(lss, "survey.lss");
    expect(limesurvey.sourceFormat).toBe("limesurvey");
    expect(limesurvey.tree.root.formName).toContain("LimeSurvey designer service");
    const lsFields = limesurvey.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(lsFields.map((field) => field.props?.label)).toEqual(expect.arrayContaining(["Your name", "Continue?", "Future"]));
    expect(limesurvey.issues.some((issue) => issue.code === "limesurvey-question-type-unmapped")).toBe(true);
  });

  it("imports Tally, Fillout and Cognito Forms exports into designer trees with issues", () => {
    const tally = {
      id: "tally-designer",
      name: "Tally designer service",
      blocks: [
        { id: "b1", type: "INPUT_TEXT", payload: { name: "fullName", text: "Your name", required: true } },
        { id: "b2", type: "MULTIPLE_CHOICE", payload: { name: "service", text: "Pick one", options: [{ id: "a", text: "Alpha" }] } },
        { id: "b3", type: "FUTURE_BLOCK", payload: { name: "future", text: "Future" } },
      ],
    };
    const tallyParsed = parseImportedTreeWithIssues(JSON.stringify(tally), "form.tally.json");
    expect(tallyParsed.sourceFormat).toBe("tally");
    expect(tallyParsed.tree.root.formName).toContain("Tally designer service");
    expect(tallyParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label)).toEqual(
      expect.arrayContaining(["Your name", "Pick one", "Future"]),
    );
    expect(tallyParsed.issues.some((issue) => issue.code === "tally-block-type-unmapped")).toBe(true);

    const fillout = {
      id: "fillout-designer",
      name: "Fillout designer service",
      steps: [
        {
          id: "s1",
          name: "Page one",
          elements: [
            { id: "e1", type: "ShortAnswer", name: "fullName", title: "Your name", required: true },
            { id: "e2", type: "StarRating", name: "score", title: "Satisfaction", max: 5 },
            { id: "e3", type: "FutureWidget", name: "future", title: "Future" },
          ],
        },
      ],
      settings: { theme: "light" },
    };
    const filloutParsed = parseImportedTreeWithIssues(JSON.stringify(fillout), "form.fillout.json");
    expect(filloutParsed.sourceFormat).toBe("fillout");
    expect(filloutParsed.tree.root.formName).toContain("Fillout designer service");
    expect(
      filloutParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Your name", "Satisfaction", "Future"]));
    expect(filloutParsed.issues.some((issue) => issue.code === "fillout-element-type-unmapped")).toBe(true);
    expect(filloutParsed.issues.some((issue) => issue.code === "fillout-settings-preserved")).toBe(true);

    const cognito = {
      Name: "Cognito designer service",
      Key: "cognito-designer",
      Fields: [
        { Id: "f1", Key: "fullName", Type: "Text", Label: "Your name", Required: true },
        { Id: "f2", Key: "service", Type: "Choice", Label: "Pick one", Options: [{ Value: "a", Text: "Alpha" }] },
        { Id: "f3", Key: "future", Type: "FutureWidget", Label: "Future" },
      ],
    };
    const cognitoParsed = parseImportedTreeWithIssues(JSON.stringify(cognito), "form.cognito.json");
    expect(cognitoParsed.sourceFormat).toBe("cognitoforms");
    expect(cognitoParsed.tree.root.formName).toContain("Cognito designer service");
    expect(
      cognitoParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Your name", "Pick one", "Future"]));
    expect(cognitoParsed.issues.some((issue) => issue.code === "cognitoforms-field-type-unmapped")).toBe(true);
  });

  it("imports ServiceNow and Salesforce enterprise exports into designer trees with issues", () => {
    const servicenow = {
      sys_id: "sn-designer",
      title: "ServiceNow designer service",
      variables: [
        { name: "fullName", label: "Your name", type: "single_line_text", mandatory: true, order: 1 },
        { name: "model", label: "Laptop model", type: "select_box", order: 2, choices: [{ label: "Standard", value: "standard" }] },
        { name: "future", label: "Future", type: "future_type", order: 3 },
      ],
      client_scripts: [{ name: "onLoad", script: "alert(1)" }],
    };
    const snParsed = parseImportedTreeWithIssues(JSON.stringify(servicenow), "form.servicenow.json");
    expect(snParsed.sourceFormat).toBe("servicenow");
    expect(snParsed.tree.root.formName).toContain("ServiceNow designer service");
    expect(
      snParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Your name", "Laptop model", "Future"]));
    expect(snParsed.issues.some((issue) => issue.code === "servicenow-scripts-preserved")).toBe(true);
    expect(snParsed.issues.some((issue) => issue.code === "servicenow-variable-type-unmapped")).toBe(true);

    const salesforceFlow = {
      id: "sf-designer",
      label: "Salesforce designer service",
      processType: "Flow",
      screens: [
        {
          name: "Screen_1",
          label: "Your details",
          fields: [
            { name: "fullName", fieldText: "Your name", fieldType: "InputField", dataType: "String", isRequired: true },
            {
              name: "service",
              fieldText: "Pick one",
              fieldType: "Dropdown",
              dataType: "String",
              options: [{ label: "Alpha", value: "a" }],
            },
            { name: "future", fieldText: "Future", fieldType: "FutureWidget", dataType: "String" },
          ],
        },
      ],
      decisions: [{ name: "Decision_1" }],
    };
    const sfParsed = parseImportedTreeWithIssues(JSON.stringify(salesforceFlow), "form.salesforce.json");
    expect(sfParsed.sourceFormat).toBe("salesforce");
    expect(sfParsed.tree.root.formName).toContain("Salesforce designer service");
    expect(
      sfParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Your name", "Pick one", "Future"]));
    expect(sfParsed.issues.some((issue) => issue.code === "salesforce-flow-logic-preserved")).toBe(true);
    expect(sfParsed.issues.some((issue) => issue.code === "salesforce-flow-field-type-unmapped")).toBe(true);

    const omni = {
      OmniProcessType: "OmniScript",
      omniProcessId: "omni-designer",
      label: "OmniScript designer service",
      elements: [
        {
          type: "Step",
          name: "step1",
          label: "About you",
          elements: [
            { type: "Text", name: "fullName", label: "Your name", required: true },
            { type: "Single Select", name: "service", label: "Pick one", options: [{ label: "Alpha", value: "a" }] },
          ],
        },
      ],
    };
    const omniParsed = parseImportedTreeWithIssues(JSON.stringify(omni), "form.omniscript.json");
    expect(omniParsed.sourceFormat).toBe("salesforce");
    expect(omniParsed.tree.root.formName).toContain("OmniScript designer service");
    expect(
      omniParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Your name", "Pick one"]));
  });

  it("imports FormAssembly XML/JSON and Formstack API exports into designer trees with issues", () => {
    const formassemblyXml = `<form version="3" id="fa-designer"><title>FormAssembly designer service</title><page><name>Page one</name><field id="tfa_1" type="text"><title>Your name</title><required>true</required></field><field id="tfa_2" type="radio"><title>Pick one</title><option value="a">Alpha</option></field><field id="tfa_3" type="future_type"><title>Future</title></field></page></form>`;
    const faParsed = parseImportedTreeWithIssues(formassemblyXml, "form.formassembly.xml");
    expect(faParsed.sourceFormat).toBe("formassembly");
    expect(faParsed.tree.root.formName).toContain("FormAssembly designer service");
    expect(
      faParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Your name", "Pick one", "Future"]));
    expect(faParsed.issues.some((issue) => issue.code === "formassembly-field-type-unmapped")).toBe(true);

    const formstack = {
      id: 7,
      name: "Formstack designer service",
      submit_button_title: "Send",
      use_ssl: 1,
      fields: [
        { id: 1, type: "text", label: "Your name", required: 1 },
        { id: 2, type: "radio", label: "Pick one", options: "Alpha\nBeta" },
        { id: 3, type: "future_widget", label: "Future" },
      ],
    };
    const fsParsed = parseImportedTreeWithIssues(JSON.stringify(formstack), "form.formstack.json");
    expect(fsParsed.sourceFormat).toBe("formstack");
    expect(fsParsed.tree.root.formName).toContain("Formstack designer service");
    expect(
      fsParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Your name", "Pick one", "Future"]));
    expect(fsParsed.issues.some((issue) => issue.code === "formstack-field-type-unmapped")).toBe(true);
  });

  it("imports Jira Service Management and Dynamics 365 Customer Voice exports into designer trees", () => {
    const jira = {
      requestTypeId: "88",
      requestTypeName: "Jira designer service",
      fields: [
        { fieldId: "summary", name: "Summary", required: true, fieldType: "textfield" },
        { fieldId: "customfield_1", name: "Pick one", fieldType: "select", validValues: [{ value: "a", label: "Alpha" }] },
        { fieldId: "customfield_2", name: "Future", fieldType: "future_type" },
      ],
    };
    const jiraParsed = parseImportedTreeWithIssues(JSON.stringify(jira), "form.jira.json");
    expect(jiraParsed.sourceFormat).toBe("jiraservicemanagement");
    expect(jiraParsed.tree.root.formName).toContain("Jira designer service");
    expect(
      jiraParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Summary", "Pick one", "Future"]));
    expect(jiraParsed.issues.some((issue) => issue.code === "jira-field-type-unmapped")).toBe(true);

    const dynamics = {
      customerVoice: true,
      id: "cv-designer",
      name: "Customer Voice designer service",
      questions: [
        { id: "q1", type: "Text", question: "Your name", required: true },
        { id: "q2", type: "Choice", question: "Pick one", choices: [{ value: "a", label: "Alpha" }] },
        { id: "q3", type: "FutureType", question: "Future" },
      ],
    };
    const dynamicsParsed = parseImportedTreeWithIssues(JSON.stringify(dynamics), "form.customervoice.json");
    expect(dynamicsParsed.sourceFormat).toBe("dynamicscustomervoice");
    expect(dynamicsParsed.tree.root.formName).toContain("Customer Voice designer service");
    expect(
      dynamicsParsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label),
    ).toEqual(expect.arrayContaining(["Your name", "Pick one", "Future"]));
    expect(dynamicsParsed.issues.some((issue) => issue.code === "dynamics-customer-voice-question-type-unmapped")).toBe(true);
  });

  it("imports Service Designer process/case exports with flow stages, parallel branches and case automation", () => {
    const process = {
      product: "Service Designer",
      kind: "process",
      processId: "AF-Process-designer-1",
      processName: "Designer process",
      case: {
        caseType: "DesignerCase",
        queue: "designer-queue",
        priority: "high",
        slaMinutes: 60,
        tasks: [{ id: "designer-review", title: "Review designer case", assignedTo: "team@example.gov.uk", dueInMinutes: 30 }],
      },
      stages: [
        {
          id: "AF-Stage-start",
          name: "Start",
          type: "form",
          sections: [
            {
              id: "start",
              name: "Start details",
              fields: [{ type: "text", props: { label: "Full name", dataName: "FullName", mandatory: true } }],
            },
          ],
          next: "AF-Stage-split",
        },
        {
          id: "AF-Stage-split",
          name: "Split checks",
          type: "parallel",
          branches: [
            { id: "left", title: "Left check", start: "AF-Stage-left" },
            { id: "right", title: "Right check", start: "AF-Stage-right" },
          ],
          next: "AF-Stage-end",
        },
        {
          id: "AF-Stage-left",
          name: "Left check",
          type: "form",
          fields: [{ type: "text", props: { label: "Left value", dataName: "LeftValue" } }],
          next: "AF-Stage-end",
        },
        {
          id: "AF-Stage-right",
          name: "Right check",
          type: "form",
          fields: [{ type: "text", props: { label: "Right value", dataName: "RightValue" } }],
          next: "AF-Stage-end",
        },
        {
          id: "AF-Stage-review",
          name: "Case review",
          type: "task",
          task: { id: "stage-review", title: "Review staged case", dueInMinutes: 45 },
          next: "AF-Stage-end",
        },
        { id: "AF-Stage-end", name: "Done", type: "confirmation" },
      ],
    };
    const parsed = parseImportedTreeWithIssues(JSON.stringify(process), "process.case.json");
    expect(parsed.sourceFormat).toBe("achieveforms");
    expect(parsed.tree.root.formName).toBe("Designer process");
    expect(parsed.tree.root.sections.map((section) => section.name)).toEqual(["Start details", "Left check", "Right check"]);
    expect(parsed.tree.root.sections.flatMap((section) => section.fields ?? []).map((field) => field.props?.label)).toEqual([
      "Full name",
      "Left value",
      "Right value",
    ]);
    expect(parsed.issues.map((issue) => issue.code)).toContain("achieve-export-process-preserved");
    expect(parsed.tree.root.props.crownFormsCaseAutomation).toMatchObject({
      sourceProcessId: "AF-Process-designer-1",
      caseType: "DesignerCase",
      queue: "designer-queue",
      priority: "high",
      slaMinutes: 60,
    });
    expect(parsed.flow).toBeDefined();
    const split = parsed.flow!.stages.find((stage) => stage.title === "Split checks")!;
    expect(split).toMatchObject({ type: "parallel" });
    expect(split.branches?.map((branch) => `${branch.id}:${branch.title}`)).toEqual([
      "left:Left check",
      "right:Right check",
    ]);
    expect(parsed.flow!.stages.find((stage) => stage.title === "Case review")).toMatchObject({ type: "action" });
    expect(parsed.flow!.stages.find((stage) => stage.title === "Done")).toMatchObject({ type: "confirmation" });

    // The imported flow draft matches the designer tree sections (no duplicate/missing sections).
    const initial = createInitialFlow(parsed.tree, parsed.flow);
    expect(initial.stages.map((stage) => `${stage.type}:${stage.title}`)).toEqual([
      "form:Start details",
      "parallel:Split checks",
      "form:Left check",
      "form:Right check",
      "action:Case review",
      "confirmation:Done",
    ]);
    const converted = convertToForm(structuredClone(parsed.tree)).form;
    const sectionIds = new Set(converted.sections.map((section) => section.id));
    expect(
      initial.stages.filter((stage) => stage.type === "form").every((stage) => stage.sectionId && sectionIds.has(stage.sectionId)),
    ).toBe(true);
    const automation = getCaseAutomationConfig(converted)!;
    expect(automation.tasks.map((task) => task.id).sort()).toEqual(["designer-review", "stage-review"]);
    expect(automation.tasks.find((task) => task.id === "designer-review")).toMatchObject({
      title: "Review designer case",
      assignedTo: "team@example.gov.uk",
      dueOffsetMinutes: 30,
    });
    expect(parsed.flow ? createInitialFlow(parsed.tree, parsed.flow).stages.length : 0).toBe(6);
  });

  it("imports Drupal Webform YAML and jQuery formBuilder JSON file bytes into the designer", () => {
    const drupalBytes = new Uint8Array(
      fs.readFileSync(path.join(REPO_ROOT, "corpus/vendor/drupal/webform/street-works-permit.yml")),
    );
    const drupal = parseImportedTreeWithIssues(drupalBytes, "street-works-permit.yml");
    expect(drupal.sourceFormat).toBe("drupalwebform");
    expect(drupal.tree.root.formName).toBe("Street works permit");
    expect(drupal.tree.root.sections.map((section) => section.name)).toEqual(["Form", "Works details"]);
    const drupalFields = drupal.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(drupalFields.map((field) => field.props?.label)).toEqual(
      expect.arrayContaining(["Full name", "Email address", "Legacy addresses"]),
    );
    expect(drupal.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["drupalwebform-handler-preserved", "drupalwebform-field-unsupported"]),
    );
    expect(createInitialFlow(drupal.tree, drupal.flow ?? null).stages.length).toBeGreaterThan(0);

    const formBuilderBytes = new Uint8Array(
      fs.readFileSync(path.join(REPO_ROOT, "corpus/vendor/jquery-form-builder/contact-us.json")),
    );
    const formBuilder = parseImportedTreeWithIssues(formBuilderBytes, "contact-us.json");
    expect(formBuilder.sourceFormat).toBe("jqueryformbuilder");
    expect(formBuilder.tree.root.formName).toBe("Contact us");
    const formBuilderFields = formBuilder.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(formBuilderFields.map((field) => field.props?.label)).toEqual(
      expect.arrayContaining(["Full name", "Email address", "Mystery widget"]),
    );
    expect(formBuilder.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["jqueryformbuilder-field-unsupported", "jqueryformbuilder-button-preserved"]),
    );
    expect(createInitialFlow(formBuilder.tree, formBuilder.flow ?? null).stages.length).toBeGreaterThan(0);

    const formidableBytes = new Uint8Array(
      fs.readFileSync(path.join(REPO_ROOT, "corpus/vendor/formidable-forms/street-works-enquiry.json")),
    );
    const formidable = parseImportedTreeWithIssues(formidableBytes, "street-works-enquiry.json");
    expect(formidable.sourceFormat).toBe("formidableforms");
    expect(formidable.tree.root.formName).toBe("Street works enquiry");
    const formidableFields = formidable.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(formidableFields.map((field) => field.props?.label)).toEqual(
      expect.arrayContaining(["Full name", "People involved", "Legacy widget"]),
    );
    expect(formidable.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "formidableforms-action-preserved",
        "formidableforms-field-unsupported",
        "formidableforms-repeater-approximated",
      ]),
    );
    expect(createInitialFlow(formidable.tree, formidable.flow ?? null).stages.length).toBeGreaterThan(0);

    const orbeonBytes = new Uint8Array(
      fs.readFileSync(path.join(REPO_ROOT, "corpus/vendor/orbeon-forms/street-works-permit.xhtml")),
    );
    const orbeon = parseImportedTreeWithIssues(orbeonBytes, "street-works-permit.xhtml");
    expect(orbeon.sourceFormat).toBe("orbeonforms");
    expect(orbeon.tree.root.formName).toBe("Street works permit");
    expect(orbeon.tree.root.sections.map((section) => section.name)).toEqual(["Your details", "Works details"]);
    const orbeonFields = orbeon.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(orbeonFields.map((field) => field.props?.label)).toEqual(
      expect.arrayContaining(["Full name", "People involved", "Legacy widget"]),
    );
    expect(orbeon.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "orbeonforms-translations-preserved",
        "orbeonforms-control-unsupported",
        "orbeonforms-calculation-preserved",
      ]),
    );
    expect(createInitialFlow(orbeon.tree, orbeon.flow ?? null).stages.length).toBeGreaterThan(0);

    const typebotBytes = new Uint8Array(
      fs.readFileSync(path.join(REPO_ROOT, "corpus/vendor/typebot/street-works-chatbot.json")),
    );
    const typebot = parseImportedTreeWithIssues(typebotBytes, "street-works-chatbot.json");
    expect(typebot.sourceFormat).toBe("typebot");
    expect(typebot.tree.root.formName).toBe("Street works chatbot");
    expect(typebot.tree.root.sections.map((section) => section.name)).toEqual(["Your details", "Works details", "Summary"]);
    const typebotFields = typebot.tree.root.sections.flatMap((section) => section.fields ?? []);
    expect(typebotFields.map((field) => field.props?.label)).toEqual(
      expect.arrayContaining(["Full name", "Site plan", "Permit fee"]),
    );
    expect(typebot.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["typebot-branching-preserved", "typebot-code-preserved", "typebot-payment-approximated"]),
    );
    expect(createInitialFlow(typebot.tree, typebot.flow ?? null).stages.length).toBe(4);

    // A YAML-looking file that is not a supported format still reports a clear error.
    expect(() => parseImportedTreeWithIssues("id: unknown\n", "bad.yml")).toThrow(/could not be recognised/i);
  });

  it("reports unrecognised or malformed JSON clearly", () => {
    expect(() => parseImportedTreeWithIssues("not json", "bad.json")).toThrow(/valid JSON/i);
    expect(() => parseImportedTreeWithIssues(JSON.stringify({ hello: "world" }), "mystery.json")).toThrow(
      /could not be recognised/i,
    );
  });
});
