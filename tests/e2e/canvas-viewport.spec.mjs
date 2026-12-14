import { test, expect, register, create, saved, node, addRectangle } from './fixtures.mjs';

const canvas = page => page.locator('#canvas svg.diagram-canvas');
const center = async locator => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const wheel = (page, event) => canvas(page).evaluate((svg, options) => {
  svg.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...options }));
}, event);
const zoomOut = (page, point) => wheel(page, {
  clientX: point.x, clientY: point.y, ctrlKey: true, deltaY: Math.log(2) / .006,
});
const screenScale = locator => locator.evaluate(element => element.getScreenCTM().a);

test('滚轮及空格拖动画布保留节点，缩放锚点、网格与控制点同步', async ({ page }) => {
  await register(page);
  await create(page);
  await addRectangle(page, '起点');
  await saved(page);
  const target = node(page, '起点');
  const shape = target.locator('[data-shape-outline]');
  const before = await target.elementHandle();
  const start = await center(shape);
  await wheel(page, { deltaX: 36, deltaY: -17 });
  const moved = await center(shape);
  expect(moved.x).toBeCloseTo(start.x - 36, 1);
  expect(moved.y).toBeCloseTo(start.y + 17, 1);

  await page.keyboard.down('Space');
  await page.mouse.move(moved.x, moved.y);
  await page.mouse.down();
  await page.mouse.move(moved.x + 28, moved.y + 22, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  const anchor = await center(shape);
  expect(anchor.x).toBeCloseTo(moved.x + 28, 0);
  expect(anchor.y).toBeCloseTo(moved.y + 22, 0);
  await zoomOut(page, anchor);
  expect(await before.evaluate(element => element.isConnected)).toBe(true);
  expect(await screenScale(shape)).toBeCloseTo(.5, 4);
  const after = await center(shape);
  expect(Math.hypot(after.x - anchor.x, after.y - anchor.y)).toBeLessThan(1);
  await expect(canvas(page).locator('pattern')).toHaveAttribute('width', '10');
  await expect(canvas(page).locator('pattern circle')).toHaveAttribute('r', '0.7');
  expect(await screenScale(canvas(page).locator('[data-resize-handle="se"]'))).toBeCloseTo(1);
  await target.locator('text').hover();
  const port = target.locator('.ports-hovered [data-port="right"]');
  expect(await screenScale(port)).toBeCloseTo(1);
  const outline = await shape.boundingBox();
  expect((await center(port)).x - outline.x - outline.width).toBeCloseTo(26, 0);
  await zoomOut(page, after);
  expect(await screenScale(port)).toBeCloseTo(1);

  const source = await center(shape);
  await page.mouse.move(source.x, source.y);
  await page.mouse.down();
  await page.mouse.move(source.x + 50, source.y, { steps: 3 });
  await page.mouse.up();
  const dragged = await center(shape);
  expect(dragged.x - source.x).toBeCloseTo(50, 0);
  await wheel(page, { deltaX: 10 });
  expect((await center(shape)).x).toBeCloseTo(dragged.x - 10, 1);
});

test('窗口缩小与旋转保留编辑焦点、缩放比例和用户主动移开的视野', async ({ page }) => {
  await register(page);
  await create(page);
  await addRectangle(page, '编辑焦点');
  await saved(page);
  const target = node(page, '编辑焦点').locator('text');
  await zoomOut(page, await center(target));
  const visible = () => target.evaluate(text => {
    const rect = text.getBoundingClientRect(), area = text.ownerSVGElement.getBoundingClientRect();
    return rect.left >= area.left && rect.top >= area.top && rect.right <= area.right && rect.bottom <= area.bottom;
  });
  for (const [width, height] of [[840, 570], [390, 844], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(visible).toBe(true);
    await expect(page.locator('#zoom-value')).toHaveText('50%');
  }
  await wheel(page, { deltaX: 2000 });
  await page.setViewportSize({ width: 900, height: 600 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await visible()).toBe(false);
  await page.keyboard.press('f');
  await expect.poll(visible).toBe(true);
});

test('脑图缩放后折叠、展开和连线控制点可用', async ({ page }) => {
  await register(page);
  await create(page, 'mind');
  const root = node(page, '中心主题');
  await root.click();
  await page.keyboard.press('Tab');
  const input = page.getByRole('textbox', { name: '编辑文字', exact: true });
  await input.fill('子主题');
  await input.press('Enter');
  await saved(page);
  await root.click();
  const fold = canvas(page).locator('[data-fold-node]');
  await zoomOut(page, await center(root.locator('text')));
  expect(await screenScale(fold)).toBeCloseTo(1);
  await fold.click();
  await expect(node(page, '子主题')).toHaveCount(0);
  await wheel(page, { deltaX: 23 });
  await expect(canvas(page).locator('.canvas-edge')).toHaveCount(0);
  await fold.click();
  await expect(node(page, '子主题')).toHaveCount(1);
  const path = canvas(page).locator('.canvas-edge path').first();
  // Horizontal paths have no bounding-box height even with a wide stroke.
  const point = await path.evaluate(line => {
    const hit = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM());
    return { x: hit.x, y: hit.y };
  });
  await page.mouse.move(10, 10);
  await page.mouse.click(point.x, point.y);
  const handle = canvas(page).locator('[data-edge-end="source"]');
  await expect(handle).toBeVisible();
  await zoomOut(page, point);
  expect(await screenScale(handle)).toBeCloseTo(1);
  expect((await screenScale(path)) * Number(await path.getAttribute('stroke-width'))).toBeCloseTo(14);
});
