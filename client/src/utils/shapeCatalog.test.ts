import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import {
  SHAPE_CATALOG,
  searchGraphicsCatalog,
  searchHitLabel,
  shapeLabel,
  shapesInCategory,
  summaryWithDescription,
} from './shapeCatalog';

describe('shapeCatalog', () => {
  it('excludes axe from the public catalog while keeping other everyday shapes', () => {
    expect(SHAPE_CATALOG.some(s => s.kind === 'axe')).toBe(false);
    expect(SHAPE_CATALOG.some(s => s.kind === 'apple')).toBe(true);
  });

  it('keeps math quick shapes only in the math category', () => {
    const mathKinds = shapesInCategory('math').map(s => s.kind);
    expect(mathKinds).toContain('triangle');
    expect(mathKinds).toContain('pieChart');
    expect(shapesInCategory('basics').some(s => s.category === 'math')).toBe(false);
  });

  it('search finds tools and shapes with category chips', () => {
    const volcano = searchGraphicsCatalog('volcano');
    expect(volcano.some(h => h.kind === 'shape' && h.shape.kind === 'volcano')).toBe(true);

    const cube = searchGraphicsCatalog('cube');
    expect(cube.some(h => h.kind === 'mathQuickShape' && h.shape.kind === 'cube')).toBe(true);

    const fraction = searchGraphicsCatalog('fraction');
    expect(fraction.some(h => h.kind === 'mathTool' && h.tool.id === 'fraction')).toBe(true);

    const times = searchGraphicsCatalog('times table');
    expect(times.some(h => h.kind === 'mathTool' && h.tool.id === 'multiplicationChart')).toBe(true);

    expect(searchGraphicsCatalog('axe')).toEqual([]);
    expect(searchGraphicsCatalog('axes').some(h => h.kind === 'mathQuickShape' && h.shape.kind === 'coordinateAxes')).toBe(true);
  });

  it('lists the six mitosis stages in cell-cycle order under Science and finds them by "mitosis"', () => {
    const order = ['interphase', 'prophase', 'metaphase', 'anaphase', 'telophase', 'cytokinesis'];
    const scienceKinds = shapesInCategory('science').map(s => s.kind as string);
    const positions = order.map(k => scienceKinds.indexOf(k));
    expect(positions.every(p => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);

    const hits = searchGraphicsCatalog('mitosis').filter(h => h.kind === 'shape');
    expect(hits.map(h => (h.kind === 'shape' ? h.shape.kind : ''))).toEqual(order);
    expect(searchGraphicsCatalog('prophase').some(h => h.kind === 'shape' && h.shape.kind === 'prophase')).toBe(true);
    expect(searchGraphicsCatalog('cell division').length).toBeGreaterThanOrEqual(order.length);
  });

  it('lists balloons and confetti under Everyday and finds both by "party" or "birthday"', () => {
    const everyday = shapesInCategory('everyday').map(s => s.kind as string);
    expect(everyday).toContain('balloons');
    expect(everyday).toContain('confetti');
    for (const q of ['party', 'birthday', 'celebration']) {
      const kinds = searchGraphicsCatalog(q).map(h => (h.kind === 'shape' ? h.shape.kind : ''));
      expect(kinds).toEqual(expect.arrayContaining(['balloons', 'confetti']));
    }
    expect(searchGraphicsCatalog('balloon').some(h => h.kind === 'shape' && h.shape.kind === 'balloons')).toBe(true);
  });

  it('adds the teaching description to the summary only when opted in', () => {
    const base = 'Metaphase (Mitosis) (size 15, outline)';
    expect(summaryWithDescription(base, 'metaphase', false)).toBe(base);
    expect(summaryWithDescription(base, 'metaphase', true)).toContain('line up in the middle of the cell');
    expect(summaryWithDescription('Atom (size 15, outline)', 'atom', true)).toBe('Atom (size 15, outline)');
  });

  describe('in another UI language', () => {
    afterEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('names shapes in that language and finds them by translated or English name', async () => {
      await i18n.changeLanguage('es');
      expect(shapeLabel('heart')).toBe('Corazón');
      const hits = searchGraphicsCatalog('corazón');
      expect(hits.some(h => h.kind === 'shape' && h.shape.kind === 'heart')).toBe(true);
      expect(hits.map(searchHitLabel)).toContain('Corazón');
      expect(searchGraphicsCatalog('heart').some(h => h.kind === 'shape' && h.shape.kind === 'heart')).toBe(true);
    });

    it('matches part of a name in scripts without spaces, such as Chinese', async () => {
      await i18n.changeLanguage('zh');
      expect(searchGraphicsCatalog('显微').some(h => h.kind === 'shape' && h.shape.kind === 'microscope')).toBe(true);
    });

    it('translates the teaching description added to a summary', async () => {
      await i18n.changeLanguage('fr');
      expect(summaryWithDescription('x', 'metaphase', true)).toContain('s’alignent au milieu de la cellule');
    });
  });
});
