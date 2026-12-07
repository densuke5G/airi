import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4'

/** Apply SDK-smoothed gaze after the authored motion, before physics and rendering. */
export function applyEyesFirstFocus(
  model: Pick<Cubism4InternalModel['coreModel'], 'addParameterValueById'>,
  focus: Pick<Cubism4InternalModel['focusController'], 'x' | 'y'>,
) {
  model.addParameterValueById('ParamEyeBallX', focus.x * 0.5)
  model.addParameterValueById('ParamEyeBallY', focus.y * 0.5)
  model.addParameterValueById('ParamAngleX', focus.x * 4)
  model.addParameterValueById('ParamAngleY', focus.y * 3)
  model.addParameterValueById('ParamAngleZ', -focus.x * focus.y * 0.5)
  model.addParameterValueById('ParamBodyAngleX', focus.x * 0.5)
}
