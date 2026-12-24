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
  projectImportBrief,
  mermaidType,
  matchRenderedNode,
  syncColorClasses,
  diagramChanges,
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
  assert.match(source, /classDef hs_api_[a-z0-9]+ fill:#4f8cff,stroke:#4f8cff,color:#ffffff;/);
  assert.match(source, /class api hs_api_[a-z0-9]+;/);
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

test('project import brief builds the first diagram from project contents as the selected type', () => {
  const mermaid = projectImportBrief({ id: 'd1', title: 'System architecture', kind: 'mermaid' });
  assert.match(mermaid, /Create the first Hot Swap project diagram/);
  assert.match(mermaid, /importing this project as a Mermaid chart/);
  assert.match(mermaid, /kind mermaid/);
  assert.match(mermaid, /hotswap diagram set d1 --kind mermaid --source/);
  assert.match(mermaid, /Inspect the repository/);

  const block = projectImportBrief({ id: 'd2', title: 'System block diagram', kind: 'block' });
  assert.match(block, /as a system block diagram/);
  assert.match(block, /kind block/);
  assert.match(block, /subgraph … end/);
  assert.match(block, /hotswap diagram set d2 --kind block --source/);
});

test('removing an edge keeps its endpoint nodes and removing a middle node keeps isolated survivors', () => {
  const onlyEdge = removeEdge('flowchart LR\n  api["API"] --> db[("Database")]\n', 'api', 'db');
  const parsed = parseMermaid(onlyEdge);
  assert.deepEqual(parsed.nodes.map((n) => n.id), ['api', 'db']);
  assert.equal(parsed.edges.length, 0);

  const chain = removeNode('flowchart LR\n  ui --> api --> db\n', 'api');
  const after = parseMermaid(chain);
  assert.deepEqual(after.nodes.map((n) => n.id), ['ui', 'db']);
  assert.equal(after.edges.length, 0);
});


test('shapes, real labels and preserved statements survive label, edge and node mutations', () => {
  const source = `flowchart LR
  api["API gateway"] --> db[("Database")]
  api --> auth["Auth"]
`;
  const afterNodeRemove = removeNode(source, 'auth');
  assert.match(afterNodeRemove, /api\["API gateway"\] --> db\[\("Database"\)\]/);
  assert.match(afterNodeRemove, /^  api$/m);
  assert.doesNotMatch(afterNodeRemove, /api\["api"\]/);
  const afterNode = parseMermaid(afterNodeRemove);
  assert.equal(afterNode.nodes.find((n) => n.id === 'api').title, 'API gateway');
  assert.equal(afterNode.nodes.find((n) => n.id === 'db').title, 'Database');

  const afterEdgeRemove = removeEdge(source, 'api', 'db');
  assert.match(afterEdgeRemove, /api\["API gateway"\]/);
  assert.match(afterEdgeRemove, /db\[\("Database"\)\]/);
  assert.equal(parseMermaid(afterEdgeRemove).edges.length, 1);

  const relabeled = replaceNodeLabel(source, 'db', 'Data store');
  assert.match(relabeled, /db\[\("Data store"\)\]/);
  assert.match(relabeled, /api\["API gateway"\]/);
});

test('inline Mermaid link text is a label, not extra nodes', () => {
  const { nodes, edges } = parseMermaid('flowchart LR\n  A -- yes --> B\n');
  assert.deepEqual(nodes.map((n) => n.id), ['A', 'B']);
  assert.deepEqual(edges, [{ from: 'A', to: 'B', label: 'yes' }]);
});

test('non-flowchart Mermaid stays renderable source-only', () => {
  const source = 'sequenceDiagram\n  Alice->>Bob: Hello\n';
  assert.equal(mermaidType(source), 'sequence');
  assert.deepEqual(parseMermaid(source), { nodes: [], edges: [], type: 'sequence' });
});

test('rendered node matching does not confuse prefix ids', () => {
  const nodes = [{ id: 'api' }, { id: 'api-gateway' }];
  assert.equal(matchRenderedNode('hs-diagram-1-flowchart-api-2', nodes)?.id, 'api');
  assert.equal(matchRenderedNode('hs-diagram-1-flowchart-api-gateway-4', nodes)?.id, 'api-gateway');
  assert.equal(matchRenderedNode('flowchart-api-gateway-4', nodes)?.id, 'api-gateway');
});

test('generated colour classes remain unique for punctuated ids', () => {
  const source = `flowchart LR
  %% hotswap-node api-v1 {"color":"#ff0000"}
  %% hotswap-node api_v1 {"color":"#00ff00"}
  api-v1 --> api_v1
`;
  const rendered = syncColorClasses(source);
  const names = [...rendered.matchAll(/classDef (hs_[A-Za-z0-9_]+) /g)].map((m) => m[1]);
  assert.equal(names.length, 2);
  assert.notEqual(names[0], names[1]);
});


test('change preview counts added, changed, removed nodes and links', () => {
  const before = 'flowchart LR\n  a["A"] --> b["B"]\n';
  const after = 'flowchart LR\n  a["A2"] --> c["C"]\n';
  const d = diagramChanges(before, after);
  assert.deepEqual(d.added.map((n) => n.id), ['c']);
  assert.deepEqual(d.changed.map((n) => n.id), ['a']);
  assert.deepEqual(d.removed.map((n) => n.id), ['b']);
  assert.equal(d.edgesAdded.length, 1);
  assert.equal(d.edgesRemoved.length, 1);
});

test('frontmatter before a flowchart declaration is not parsed as nodes', () => {
  const source = '---\ntitle: Example\n---\nflowchart LR\n  api["API"] --> db[("DB")]\n';
  assert.equal(mermaidType(source), 'flowchart');
  assert.deepEqual(parseMermaid(source).nodes.map((n) => n.id), ['api', 'db']);
});

test('apostrophes in unquoted labels stay inside one node', () => {
  const { nodes, edges } = parseMermaid(`flowchart LR\n  A[User's data] --> B["End"]\n`);
  assert.deepEqual(nodes.map((n) => [n.id, n.title]), [['A', "User's data"], ['B', 'End']]);
  assert.deepEqual(edges, [{ from: 'A', to: 'B', label: '' }]);
});

test('description-only node updates preserve the existing label markup', () => {
  const source = 'flowchart LR\n  db[(Primary<br/>Database)]\n';
  const next = updateNode(source, 'db', {
    title: 'Primary / Database', description: 'Durable data', tags: ['storage'], color: '#123456', todo: true,
  });
  assert.match(next, /db\[\(Primary<br\/>Database\)\]/);
  assert.equal(parseMermaid(next).nodes[0].description, 'Durable data');
});
