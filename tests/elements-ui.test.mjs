import test from 'node:test';
import assert from 'node:assert/strict';
import { filteredShapes, edgePreset, connectionPreview, shapeOptions } from '../dist/elements-ui.js';
import { SHAPE_CATALOG } from '../dist/model.js';

test('search covers Chinese names, English IDs, category filtering and empty results', () => {
  assert.equal(filteredShapes().length, SHAPE_CATALOG.length);
  assert.ok(filteredShapes('文档').some(shape => shape.id === 'document'));
  assert.ok(filteredShapes('swimlane').some(shape => shape.id === 'swimlane-h'));
  const category = SHAPE_CATALOG.find(shape => shape.id === 'document').category;
  assert.ok(filteredShapes('', category).every(shape => shape.category === category));
  assert.equal(filteredShapes('不存在的图形xyz').length, 0);
});

test('presets contain only style, preserve independent values and render both markers', () => {
  const preset = edgePreset('both');
  assert.equal(preset.startArrow, 'arrow'); assert.equal(preset.endArrow, 'arrow');
  assert.equal('id' in preset, false); assert.equal('label' in preset, false);
  preset.lineWidth = 8;
  assert.equal(edgePreset('both').lineWidth, 1.8);
  assert.equal(edgePreset('unknown'), null);
  const preview = connectionPreview({ ...edgePreset('both'), color: '#ff0000' }, 'flow', 'test-line');
  assert.match(preview, /marker-start="url\(#test-line-start\)"/);
  assert.match(preview, /marker-end="url\(#test-line-end\)"/);
  assert.match(preview, /#ff0000/);
  assert.match(shapeOptions('document'), /value="document" selected/);
});
