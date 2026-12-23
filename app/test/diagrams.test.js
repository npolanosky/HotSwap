import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMermaid,
  replaceNodeLabel,
  setNodeMeta,
  addNode,
  removeNode,
  addEdge,
  removeEdge,
  updateNode,
  cleanTags,
  cleanColor,
  agentBrief,
} from '../src/diagrams.js';

test('parses Mermaid nodes, labels, links and metadata comments', () => {
  const source = `flowchart LR
  %% hotswap-node api {"description":"Public entry point","tags":["#Backend","public"],"color":"#4F8CFF"}
  ui["Web UI"] --> api["API"] --> db[("Project data")]
  api -.->|queues| jobs{{"Jobs"}}
  api:::hot
  classDef hot fill:#fff;
  style api stroke:#fff;
`;
  const { nodes, edges } = parseMermaid(source);
  assert.deepEqual(nodes.map((n) => n.id), ['ui', 'api', 'db', 'jobs']);
  const api = nodes.find((n) => n.id === 'api');
  assert.equal(api.title, 'API');
  assert.equal(api.description, 'Public entry point');
  assert.deepEqual(api.tags, ['backend', 'public']);
  assert.equal(api.color, '#4f8cff');
  assert.equal(api.todo, true);
  assert.equal(nodes.find((n) => n.id === 'db').title, 'Project data');
  assert.deepEqual(edges, [
    { from: 'ui', to: 'api', label: '' },
    { from: 'api', to: 'db', label: '' },
    { from: 'api', to: 'jobs', label: 'queues' },
  ]);
  assert.equal(nodes.some((n) => n.id === 'hot'), false, ':::class shorthand is not a node');
});

test('reference tags and todo:false opt out of generated tasks', () => {
  const source = `flowchart TD
  %% hotswap-node storage {"description":"Managed elsewhere","tags":["reference"]}
  %% hotswap-node app {"todo":false}
  app["App"] --> storage[("Storage")]
`;
  const { nodes } = parseMermaid(source);
  assert.equal(nodes.find((n) => n.id === 'storage').todo, false);
  assert.equal(nodes.find((n) => n.id === 'app').todo, false);
});

test('label and metadata edits update source and colour classes cleanly', () => {
  let source = 'flowchart LR\n  api["API"] --> db[("Database")]\n';
  source = updateNode(source, 'api', {
    title: 'Public API',
    description: 'Handles requests',
    tags: ['backend', 'public'],
    color: '#4f8cff',
    todo: true,
  });
  assert.match(source, /api\["Public API"\]/);
  assert.match(source, /%% hotswap-node api \{.*"description":"Handles requests".*\}/);
  assert.match(source, /classDef hs_api fill:#4f8cff,stroke:#4f8cff,color:#ffffff;/);
  assert.match(source, /class api hs_api;/);
  const parsed = parseMermaid(source);
  assert.equal(parsed.nodes.find((n) => n.id === 'api').title, 'Public API');
  assert.equal(parsed.nodes.find((n) => n.id === 'api').color, '#4f8cff');

  source = setNodeMeta(source, 'api', { color: null });
  assert.doesNotMatch(source, /classDef hs_api/);
  assert.equal(parseMermaid(source).nodes.find((n) => n.id === 'api').color, null);
});

test('node and edge editing preserve the rest of the graph', () => {
  let source = 'flowchart LR\n  api["API"] --> db[("Database")]\n';
  source = addNode(source, { id: 'queue', title: 'Queue' });
  source = setNodeMeta(source, 'queue', { description: 'Async jobs', tags: ['worker'], color: '#e0a45a', todo: true });
  source = addEdge(source, 'api', 'queue', 'publishes');
  assert.deepEqual(parseMermaid(source).edges, [
    { from: 'api', to: 'db', label: '' },
    { from: 'api', to: 'queue', label: 'publishes' },
  ]);
  source = removeEdge(source, 'api', 'queue', 'publishes');
  assert.deepEqual(parseMermaid(source).edges, [{ from: 'api', to: 'db', label: '' }]);
  source = removeNode(source, 'api');
  assert.deepEqual(parseMermaid(source).nodes.map((n) => n.id), ['db', 'queue']);
  assert.equal(parseMermaid(source).edges.length, 0);
});

test('adds a definition when a bare node has no shape yet', () => {
  const out = replaceNodeLabel('flowchart TD\n  api --> db\n', 'api', 'API');
  assert.equal(parseMermaid(out).nodes.find((n) => n.id === 'api').title, 'API');
  assert.deepEqual(parseMermaid(out).edges, [{ from: 'api', to: 'db', label: '' }]);
});

test('tags, colours and agent brief are normalised safely', () => {
  assert.deepEqual(cleanTags('#Backend, backend, api-core, not allowed!'), ['backend', 'api-core']);
  assert.equal(cleanColor('#AbC'), '#abc');
  assert.equal(cleanColor('red'), null);
  assert.equal(cleanColor(''), null);
  const brief = agentBrief({ id: 'd1', title: 'Architecture' });
  assert.match(brief, /hotswap diagram show d1/);
  assert.match(brief, /hotswap diagram set d1 --source/);
});
