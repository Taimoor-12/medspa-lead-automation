#!/usr/bin/env node
/**
 * Workflow Validation Script
 * Validates all n8n workflow JSON files against n8n workflow schema
 * Run: npm run validate
 */

const fs = require('fs');
const path = require('path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const { workflowSchema } = require('n8n-workflow');

const WORKFLOWS_DIR = path.join(__dirname, '..', 'workflows');
const SCHEMA = workflowSchema;

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(SCHEMA);

function validateWorkflow(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  let workflow;

  try {
    workflow = JSON.parse(content);
  } catch (e) {
    return { valid: false, errors: [`Invalid JSON: ${e.message}`] };
  }

  const valid = validate(workflow);

  if (!valid) {
    return {
      valid: false,
      errors: validate.errors.map(err => `${err.instancePath || 'root'}: ${err.message}`)
    };
  }

  // Additional custom checks
  const warnings = [];

  // Check for placeholder credentials
  const jsonStr = JSON.stringify(workflow);
  const placeholderMatches = jsonStr.match(/\{\{ CREDENTIAL_[A-Z_]+ \}\}/g);
  if (placeholderMatches) {
    warnings.push(`Contains ${placeholderMatches.length} credential placeholders (expected for portfolio)`);
  }

  // Check for hardcoded credentials (security issue)
  const hardcodedPatterns = [
    /Bearer\s+[a-zA-Z0-9-_]{20,}/,  // Bearer tokens
    /sk-[a-zA-Z0-9]{20,}/,          // OpenAI-style keys
    /gsk_[a-zA-Z0-9]{20,}/,         // Groq keys
    /xoxb-[a-zA-Z0-9-]{20,}/,       // Slack bot tokens
    /pcsk_[a-zA-Z0-9-]{20,}/,       // Pinecone keys
  ];

  for (const pattern of hardcodedPatterns) {
    if (pattern.test(jsonStr)) {
      warnings.push(`⚠️  Potential hardcoded secret detected (${pattern.source})`);
    }
  }

  // Check for required n8n fields
  if (!workflow.name) warnings.push('Missing workflow name');
  if (!workflow.nodes || workflow.nodes.length === 0) warnings.push('No nodes defined');
  if (!workflow.connections) warnings.push('No connections defined');

  return { valid: true, warnings };
}

function main() {
  console.log('🔍 Validating n8n workflows...\n');

  const files = fs.readdirSync(WORKFLOWS_DIR)
    .filter(f => f.endsWith('.json'))
    .sort();

  if (files.length === 0) {
    console.log('❌ No workflow JSON files found in', WORKFLOWS_DIR);
    process.exit(1);
  }

  let allValid = true;
  let totalWarnings = 0;

  for (const file of files) {
    const filePath = path.join(WORKFLOWS_DIR, file);
    const result = validateWorkflow(filePath);

    if (result.valid) {
      console.log(`✅ ${file}`);
      if (result.warnings && result.warnings.length > 0) {
        result.warnings.forEach(w => console.log(`   ⚠️  ${w}`));
        totalWarnings += result.warnings.length;
      }
    } else {
      console.log(`❌ ${file}`);
      result.errors.forEach(e => console.log(`   🔴 ${e}`));
      allValid = false;
    }
  }

  console.log('\n' + '='.repeat(50));
  if (allValid) {
    console.log(`✅ All ${files.length} workflows are valid!`);
    if (totalWarnings > 0) {
      console.log(`⚠️  ${totalWarnings} warning(s) — review above`);
    }
    process.exit(0);
  } else {
    console.log('❌ Validation failed');
    process.exit(1);
  }
}

main();