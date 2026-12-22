#!/usr/bin/env node
/**
 * Workflow Validation Script
 * Validates all n8n workflow JSON files for basic structure and security
 * Run: npm run validate
 */

const fs = require('fs');
const path = require('path');

const WORKFLOWS_DIR = path.join(__dirname, '..', 'workflows');

function validateWorkflow(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  let workflow;

  try {
    workflow = JSON.parse(content);
  } catch (e) {
    return { valid: false, errors: [`Invalid JSON: ${e.message}`] };
  }

  const errors = [];
  const warnings = [];

  // Required top-level fields
  if (!workflow.name) errors.push('Missing required field: name');
  if (!workflow.nodes || !Array.isArray(workflow.nodes)) errors.push('Missing or invalid nodes array');
  if (!workflow.connections || typeof workflow.connections !== 'object') errors.push('Missing or invalid connections object');
  if (!workflow.settings) warnings.push('Missing settings object');

  // Validate nodes structure
  if (Array.isArray(workflow.nodes)) {
    if (workflow.nodes.length === 0) {
      warnings.push('Workflow has no nodes');
    } else {
      workflow.nodes.forEach((node, idx) => {
        if (!node.name) errors.push(`Node ${idx}: missing name`);
        if (!node.type) errors.push(`Node ${idx} (${node.name || 'unnamed'}): missing type`);
        if (!node.typeVersion) warnings.push(`Node ${idx} (${node.name || 'unnamed'}): missing typeVersion`);
        if (!node.position || !Array.isArray(node.position)) warnings.push(`Node ${idx} (${node.name || 'unnamed'}): missing position`);
      });
    }
  }

  // Validate connections reference existing nodes
  if (workflow.connections && Array.isArray(workflow.nodes)) {
    const nodeNames = new Set(workflow.nodes.map(n => n.name));
    Object.keys(workflow.connections).forEach(sourceNode => {
      if (!nodeNames.has(sourceNode)) {
        warnings.push(`Connection references unknown source node: ${sourceNode}`);
      }
      const conns = workflow.connections[sourceNode];
      if (conns.main) {
        conns.main.forEach(branch => {
          branch.forEach(conn => {
            if (!nodeNames.has(conn.node)) {
              warnings.push(`Connection from ${sourceNode} references unknown target node: ${conn.node}`);
            }
          });
        });
      }
    });
  }

  // Security checks
  const jsonStr = JSON.stringify(workflow);

  // Check for placeholder credentials (expected)
  const placeholderMatches = jsonStr.match(/\{\{ CREDENTIAL_[A-Z_]+ \}\}/g);
  if (placeholderMatches) {
    warnings.push(`Contains ${placeholderMatches.length} credential placeholders (expected for portfolio)`);
  }

  // Check for hardcoded credentials (security issue)
  const hardcodedPatterns = [
    { pattern: /Bearer\s+[a-zA-Z0-9-_]{20,}/, name: 'Bearer token' },
    { pattern: /sk-[a-zA-Z0-9]{20,}/, name: 'OpenAI-style API key' },
    { pattern: /gsk_[a-zA-Z0-9]{20,}/, name: 'Groq API key' },
    { pattern: /xoxb-[a-zA-Z0-9-]{20,}/, name: 'Slack bot token' },
    { pattern: /pcsk_[a-zA-Z0-9-]{20,}/, name: 'Pinecone API key' },
    { pattern: /api[_-]?key[[:space:]]*[:=][[:space:]]*[\"']?[a-zA-Z0-9]{20,}/, name: 'Generic API key' },
    { pattern: /secret[[:space:]]*[:=][[:space:]]*[\"']?[a-zA-Z0-9]{20,}/, name: 'Secret' },
    { pattern: /password[[:space:]]*[:=][[:space:]]*[\"']?[a-zA-Z0-9]{8,}/, name: 'Password' },
  ];

  for (const { pattern, name } of hardcodedPatterns) {
    if (pattern.test(jsonStr)) {
      errors.push(`🔴 SECURITY: Potential hardcoded ${name} detected`);
    }
  }

  // Check for common n8n best practices
  if (workflow.settings) {
    if (workflow.settings.executionOrder !== 'v1') {
      warnings.push('executionOrder should be "v1" for modern n8n');
    }
  }

  // Check for executeWorkflow nodes with proper schema
  if (Array.isArray(workflow.nodes)) {
    workflow.nodes.forEach(node => {
      if (node.type === 'n8n-nodes-base.executeWorkflow') {
        if (!node.parameters?.workflowInputs?.schema) {
          warnings.push(`Node "${node.name}": executeWorkflow missing workflowInputs.schema`);
        }
        if (!node.parameters?.workflowId) {
          warnings.push(`Node "${node.name}": executeWorkflow missing workflowId`);
        }
      }
    });
  }

  return { valid: errors.length === 0, errors, warnings };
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
    console.log(`✅ All ${files.length} workflows passed validation!`);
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