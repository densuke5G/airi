import { describe, expect, it } from 'vitest'

import { applyEyesFirstFocus } from './cursor-focus'

describe('eyes-first cursor focus', () => {
  it.each([-1, 0, 1])('keeps authored motion and adds small head offsets for focus %s', (x) => {
    const values = new Map([['ParamAngleX', 6], ['ParamAngleY', 1.5], ['ParamAngleZ', -1.5]])
    applyEyesFirstFocus({
      addParameterValueById(id, offset) {
        values.set(id, (values.get(id) ?? 0) + offset)
      },
    }, { x, y: -x })

    expect(values.get('ParamEyeBallX')).toEqual(x * 0.5)
    expect(values.get('ParamEyeBallY')).toBeCloseTo(-x * 0.5)
    expect(values.get('ParamAngleX')).toEqual(6 + 4 * x)
    expect(values.get('ParamAngleY')).toEqual(1.5 - 3 * x)
    expect(values.get('ParamAngleZ')).toEqual(-1.5 + 0.5 * x * x)
    expect(values.get('ParamBodyAngleX')).toBeCloseTo(0.5 * x)
  })
})
