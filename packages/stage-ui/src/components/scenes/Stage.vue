<script setup lang="ts">
import type { Live2DLipSync, Live2DLipSyncOptions } from '@proj-airi/model-driver-lipsync'
import type { Profile } from '@proj-airi/model-driver-lipsync/shared/wlipsync'
import type { CaptionChannelEvent, PresenceBubbleState } from '@proj-airi/stage-shared'
import type { VrmInteractionTarget } from '@proj-airi/stage-ui-three'
import type { SpeechProviderWithExtraOptions } from '@xsai-ext/providers/utils'
import type { UnElevenLabsOptions } from 'unspeech'

import type { EmotionPayload } from '../../constants/emotions'
import type { SpeechTransport, StageTtsSession, StreamingSessionSnapshot } from '../../libs/speech/tts-session'
import type { MuseBridgeConnection, MuseSpeakDelivery, MuseSpeakOutcome, MuseSpeechState } from '../../services/muse/contracts'
import type { ZenoConnection, ZenoSpeechRequest, ZenoSpeechResult } from '../../services/zeno/contracts'

import { defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom, sleep } from '@moeru/std'
import { createLive2DLipSync } from '@proj-airi/model-driver-lipsync'
import { wlipsyncProfile } from '@proj-airi/model-driver-lipsync/shared/wlipsync'
import { createPlaybackManager, createSpeechPipeline, createTtsSegmentStream, normalizeActPayload } from '@proj-airi/pipelines-audio'
import { presenceBubbleIdle, presenceBubbleThinking } from '@proj-airi/stage-shared'
import { defaultLive2DMotionControlDynamics, Live2DScene, useLive2DMotionControl, useLive2dParams, useSettingsLive2d } from '@proj-airi/stage-ui-live2d'
import { MMDScene } from '@proj-airi/stage-ui-mmd'
import { SpineScene } from '@proj-airi/stage-ui-spine'
import { TachieScene } from '@proj-airi/stage-ui-tachie'
import { ThreeScene } from '@proj-airi/stage-ui-three'
import { animations } from '@proj-airi/stage-ui-three/assets/vrm'
import { createQueue } from '@proj-airi/stream-kit'
import { Callout } from '@proj-airi/ui'
import { useBroadcastChannel } from '@vueuse/core'
// import { createTransformers } from '@xsai-transformers/embed'
// import embedWorkerURL from '@xsai-transformers/embed/worker?worker&url'
// import { embed } from '@xsai/embed'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, onUnmounted, ref, shallowReactive, shallowRef, watch } from 'vue'

import MuseWindowShare from '../scenarios/muse-window-share.vue'
import ZenoNotice from '../scenarios/zeno-notice.vue'
import StageRenderError from './stage-render-error.vue'

import { useDuckDb } from '../../composables/use-duck-db'
import { useIOTraceBridge } from '../../composables/use-io-trace-bridge'
import { initIOTracer } from '../../composables/use-io-tracer'
import { Emotion, EMOTION_EmotionMotionName_value, EMOTION_VRMExpressionName_value, EmotionThinkMotionName } from '../../constants/emotions'
import { live2dMotionMagicProfiles, useLive2DMotionMagic, useLive2DMotionMagicSettings } from '../../features/motions/live2d'
import { getDefinedProvider } from '../../libs/providers/providers'
import { OFFICIAL_SPEECH_PROVIDER_ID, OFFICIAL_SPEECH_STREAMING_PROVIDER_ID } from '../../libs/providers/providers/official'
import { bindSpeakingStateToPlaybackManager } from '../../libs/speech/playback-speaking-state'
import { createStageTtsSession } from '../../libs/speech/tts-session'
import { registerLive2DExpressionHost } from '../../services/live2d-expression'
import { getMemoryConnection, getOptionalMemoryConnection, waitForMemoryReady } from '../../services/memory/connection'
import { markPrivateSpeechTurn, memoryTracesProtected } from '../../services/memory/privacy'
import { observeMuseBridgeConnection } from '../../services/muse/connection'
import { resolveMuseCharacterId } from '../../services/muse/contracts'
import { speakMuseDelivery } from '../../services/muse/muse-speech-host'
import { getSpeechBusContext, speechOutputGetPlaybackState } from '../../services/speech/bus'
import { observeZenoConnection } from '../../services/zeno/connection'
import { notificationMessage, notificationSpeech } from '../../services/zeno/notification-speech'
import { useLlmStreamingControlStore } from '../../stores/ai/chat-llm/streaming-control'
import { useAudioContext, useSpeakingStore } from '../../stores/audio'
import { useBackgroundStore } from '../../stores/background'
import { useChatStore } from '../../stores/chat'
import { useChatSessionStore } from '../../stores/chat/session-store'
import { useAiriCardStore } from '../../stores/modules'
import { useMemoryStore } from '../../stores/modules/memory'
import { useSpeechStore } from '../../stores/modules/speech'
import { useSettingsPresenceBubble } from '../../stores/presence-bubble'
import { useProviderConfigStore } from '../../stores/providers/config'
import { useProviderStore } from '../../stores/providers/provider'
import { useSettings } from '../../stores/settings'
import { useSpeechOutputControlStore } from '../../stores/speech-output-control'
import { useSpeechRuntimeStore } from '../../stores/speech-runtime'

const props = withDefaults(defineProps<{
  cursorPosition?: { x: number, y: number }
  enableOrbitControls?: boolean
  paused?: boolean
  zenoNoticeAvoidSide?: 'left' | 'right'
}>(), {
  enableOrbitControls: true,
  paused: false,
})

const emit = defineEmits<{ error: [error: Error] }>()
const componentState = defineModel<'pending' | 'loading' | 'mounted'>('state', { default: 'pending' })

const { getDb } = useDuckDb()
// const transformersProvider = createTransformers({ embedWorkerURL })

const vrmViewerRef = ref<InstanceType<typeof ThreeScene>>()
const live2dSceneRef = ref<InstanceType<typeof Live2DScene>>()
const spineSceneRef = ref<InstanceType<typeof SpineScene>>()
const tachieSceneRef = ref<InstanceType<typeof TachieScene>>()
const mmdSceneRef = ref<InstanceType<typeof MMDScene>>()

const settingsStore = useSettings()
const {
  stageModelRenderer,
  stageViewControlsEnabled,
  stageModelSelectedUrl,
  stageModelSelected,
  themeColorsHue,
  themeColorsHueDynamic,

} = storeToRefs(settingsStore)
const {
  live2dMotionDriver,
  live2dShadowEnabled,
  live2dMaxFps,
  live2dRenderScale,
  live2dExpressionEnabled,
} = storeToRefs(useSettingsLive2d())
// Input intents span synthesis gaps. Audio IDs include buffers queued after a
// streaming input finishes. Both must drain before the face can return to idle.
const expressionSpeechActivity = shallowReactive(new Set<string>())
const disposeExpressionHost = registerLive2DExpressionHost(
  () => stageModelRenderer.value === 'live2d' && live2dExpressionEnabled.value && !props.paused,
  undefined,
  () => expressionSpeechActivity.size > 0,
)
const live2dMotionControl = useLive2DMotionControl()
const { exclusiveOwnerId: live2dMotionControlOwnerId } = storeToRefs(live2dMotionControl)
const {
  forceViewTarget: live2dMagicForceViewTarget,
  profileId: live2dMagicProfileId,
  skipMouthOpen: live2dMagicSkipMouthOpen,
} = storeToRefs(useLive2DMotionMagicSettings())
const live2dMagicMotion = useLive2DMotionMagic({
  dataset: () => live2dMotionMagicProfiles[live2dMagicProfileId.value].dataset,
  forceViewTarget: live2dMagicForceViewTarget,
  skipMouthOpen: live2dMagicSkipMouthOpen,
  disabled: () => live2dMotionControlOwnerId.value !== null,
  publishPose: pose => live2dMotionControl.setPose('stage:live2d-motion-magic', pose, defaultLive2DMotionControlDynamics),
  releasePose: () => live2dMotionControl.release('stage:live2d-motion-magic'),
})
let live2dMagicActivationRequest = 0

watch(
  [stageModelRenderer, live2dMotionDriver, live2dMagicProfileId, () => props.paused, live2dMotionControlOwnerId],
  async ([renderer, driver, , paused, controlOwnerId]) => {
    const request = ++live2dMagicActivationRequest
    if (renderer !== 'live2d' || driver !== 'magic' || paused || controlOwnerId !== null) {
      live2dMagicMotion.stop()
      return
    }

    if (live2dMagicMotion.status.value === 'idle')
      await live2dMagicMotion.initialize()

    if (
      request !== live2dMagicActivationRequest
      || stageModelRenderer.value !== 'live2d'
      || live2dMotionDriver.value !== 'magic'
      || props.paused
      || live2dMotionControlOwnerId.value !== null
    ) {
      return
    }

    live2dMagicMotion.start()
  },
  { immediate: true },
)
const {
  spinePremultipliedAlpha,
  spineDefaultMixDuration,
  spineIdleAnimationEnabled,
  spineMaxFps,
  spineRenderScale,
} = storeToRefs(settingsStore)
const { mouthOpenSize, nowSpeaking } = storeToRefs(useSpeakingStore())
const disposePlaybackStateHandler = defineInvokeHandler(
  getSpeechBusContext(),
  speechOutputGetPlaybackState,
  () => ({ speaking: nowSpeaking.value }),
)
const { audioContext } = useAudioContext()
const currentAudioSource = ref<AudioBufferSourceNode>()
const speechOutputControlStore = useSpeechOutputControlStore()
const { latestStopRequest, effectiveSpeechMuted: speechMuted, userSpeechState } = storeToRefs(speechOutputControlStore)
const zenoConversationBusy = ref(false)
let zenoConnection: ZenoConnection | undefined
let zenoSession: StageTtsSession | undefined
let zenoGeneration = 0
let zenoCharacterVersion = 0
let zenoSynthesis: AbortController | undefined
const zenoAttempts = new Map<string, { request: ZenoSpeechRequest, started: boolean, done: boolean, failed: boolean, finish: (result: ZenoSpeechResult) => void }>()
const zenoKnownIntents = new Set<string>()
interface MuseAttempt {
  deliveryId: string
  started: boolean
  done: boolean
  failed: boolean
  unavailable: boolean
  finish: (outcome: MuseSpeakOutcome) => void
}
let museConnection: MuseBridgeConnection | undefined
let museSession: StageTtsSession | undefined
const museWaitControllers = new Set<AbortController>()
const museAttempts = new Map<string, MuseAttempt>()
const museActiveCount = ref(0)
const { sending: chatSending } = storeToRefs(useChatStore())
const chatSessions = useChatSessionStore()
let zenoChatSessionId: string | undefined
// Normal speech remains busy through synthesis and queue drain, including the gap before its first audio buffer.
const zenoBlocked = computed(() => userSpeechState.value !== 'idle' || zenoConversationBusy.value
  || chatSending.value || (expressionSpeechActivity.size > 0 && !zenoSession))

async function authorizeZeno(intentId: string): Promise<boolean> {
  const attempt = zenoAttempts.get(intentId)
  if (!attempt)
    return !zenoKnownIntents.has(intentId)
  if (speechMuted.value || zenoBlocked.value || attempt.request.generation !== zenoGeneration)
    return false
  const allowed = await zenoConnection?.authorize(attempt.request.claim.delivery.attempt_id!, zenoGeneration)
  return !!allowed && zenoAttempts.get(intentId) === attempt && !speechMuted.value && !zenoBlocked.value
    && attempt.request.generation === zenoGeneration
}

const lastVrmInteractionAt = new Map<VrmInteractionTarget, number>()
const VRM_INTERACTION_COOLDOWN_MS = 450

function getVrmInteractionExpression(target: VrmInteractionTarget) {
  if (target === 'head')
    return 'happy'
  if (target === 'leftFoot' || target === 'rightFoot')
    return 'relaxed'
  return 'surprised'
}

function onVRMInteract(target: VrmInteractionTarget) {
  const now = Date.now()
  const lastTriggeredAt = lastVrmInteractionAt.get(target) ?? 0
  if (now - lastTriggeredAt < VRM_INTERACTION_COOLDOWN_MS)
    return
  lastVrmInteractionAt.set(target, now)
  vrmViewerRef.value?.setExpression(getVrmInteractionExpression(target), 1)
}

const { onBeforeMessageComposed, onBeforeSend, onTokenLiteral, onTokenSpecial, onStreamEnd, onAssistantResponseEnd } = useChatStore()
const chatHookCleanups: Array<() => void> = []
// WORKAROUND: clear previous handlers on unmount to avoid duplicate calls when this component remounts.
//             We keep per-hook disposers instead of wiping the global chat hooks to play nicely with
//             cross-window broadcast wiring.

const providersStore = useProviderStore()

const providerStore = useProviderConfigStore()
const live2dStore = useLive2dParams()
const showStage = ref(true)
const stageRenderError = shallowRef<Error>()
const viewUpdateCleanups: Array<() => void> = []

function handleStageRenderError(error: Error) {
  stageRenderError.value = error
  emit('error', error)
}

function reportStageRenderError(error: unknown) {
  console.error(error)
  handleStageRenderError(new Error(errorMessageFrom(error) ?? 'Failed to render stage'))
}

async function retryStageRenderer() {
  stageRenderError.value = undefined
  showStage.value = false
  await nextTick()
  showStage.value = true
}

watch([stageModelRenderer, stageModelSelected, stageModelSelectedUrl], () => {
  stageRenderError.value = undefined
})

// Caption + Presentation broadcast channels
const { post: postCaption } = useBroadcastChannel<CaptionChannelEvent, CaptionChannelEvent>({ name: 'airi-caption-overlay' })
const assistantCaption = ref('')

type PresentEvent
  = | { type: 'assistant-reset' }
    | { type: 'assistant-append', text: string }
const { post: postPresent } = useBroadcastChannel<PresentEvent, PresentEvent>({ name: 'airi-chat-present' })

viewUpdateCleanups.push(live2dStore.onShouldUpdateView(async () => {
  showStage.value = false
  await settingsStore.updateStageModel()
  setTimeout(() => {
    showStage.value = true
  }, 100)
}))

const audioAnalyser = ref<AnalyserNode>()
const lipSyncStarted = ref(false)
const lipSyncLoopId = ref<number>()
const live2dLipSync = ref<Live2DLipSync>()
const live2dLipSyncOptions: Live2DLipSyncOptions = { mouthUpdateIntervalMs: 50, mouthLerpWindowMs: 50 }

function resetAssistantSpeechSurface(source: string) {
  nowSpeaking.value = false
  mouthOpenSize.value = 0
  assistantCaption.value = ''

  try {
    postCaption({ type: 'caption-assistant', text: '' })
  }
  catch (error) {
    console.warn(`[Stage] Failed to post caption reset for ${source} (channel may be closed)`, { error })
  }

  try {
    postPresent({ type: 'assistant-reset' })
  }
  catch (error) {
    console.warn(`[Stage] Failed to post present reset for ${source} (channel may be closed)`, { error })
  }
}

watch(chatSending, (sending) => {
  if (!sending)
    zenoConversationBusy.value = false
})
const { presenceOverride } = storeToRefs(useSettingsPresenceBubble())

// `sending` is raised before the request leaves and cleared once the send
// settles, which is the span the character has nothing to say yet.
//
// Unread stays at zero: nothing reports whether the chat window is showing, so
// there is no read cursor to count against.
const chatPresence = computed<PresenceBubbleState>(() => chatSending.value ? presenceBubbleThinking : presenceBubbleIdle)
const presenceBubble = computed<PresenceBubbleState>(() => presenceOverride.value ?? chatPresence.value)
const { activeCard, activeCardId: selectedCardId } = storeToRefs(useAiriCardStore())
const speechStore = useSpeechStore()
const { ssmlEnabled, activeSpeechProvider, activeSpeechModel, activeSpeechVoice, pitch } = storeToRefs(speechStore)
const activeCardId = computed(() => activeCard.value?.name ?? 'default')
const speechRuntimeStore = useSpeechRuntimeStore()
const memoryStore = useMemoryStore()
const memoryIntentRefs = new Map<string, string>()
const memoryTtsStarts = new Map<string, number>()
let stopMemorySpeechHost: (() => Promise<void>) | undefined
let memoryRecovering = false
let memoryPlaybackBlocked = false
const stopMemoryRecovery = getOptionalMemoryConnection()?.subscribe((snapshot) => {
  memoryRecovering = snapshot.recovering === true
  if (memoryRecovering || snapshot.connected)
    memoryPlaybackBlocked = memoryRecovering
})
onUnmounted(() => stopMemoryRecovery?.())

function reportMemory(referenceId: string | undefined, report: import('../../services/memory/contracts').MemoryDeliveryReport) {
  if (referenceId)
    void getMemoryConnection().report(referenceId, report).catch(() => undefined)
}
const backgroundStore = useBackgroundStore()
const { activeBackgroundUrl } = storeToRefs(backgroundStore)

const { currentMotion, availableMotions } = storeToRefs(useLive2dParams())

const emotionsQueue = createQueue<EmotionPayload>({
  handlers: [
    async (ctx) => {
      if (stageModelRenderer.value === 'vrm') {
        // console.debug('VRM emotion anime: ', ctx.data)
        const value = EMOTION_VRMExpressionName_value[ctx.data.name]
        if (!value)
          return

        await vrmViewerRef.value!.setExpression(value, ctx.data.intensity)
      }
      else if (stageModelRenderer.value === 'live2d') {
        const group = EMOTION_EmotionMotionName_value[ctx.data.name]
        if (availableMotions.value.some(motion => motion.motionName === group))
          currentMotion.value = { group }
      }
      else if (stageModelRenderer.value === 'spine') {
        spineSceneRef.value?.setEmotion(ctx.data.name, ctx.data.intensity)
      }
      else if (stageModelRenderer.value === 'tachie') {
        tachieSceneRef.value?.setEmotion(ctx.data.name, ctx.data.intensity)
      }
      else if (stageModelRenderer.value === 'mmd') {
        mmdSceneRef.value?.setEmotion(ctx.data.name, ctx.data.intensity)
      }
    },
  ],
})

const streamingControl = useLlmStreamingControlStore()

function toStageEmotionPayload(payload: { name: string, intensity: number }): EmotionPayload | undefined {
  switch (payload.name) {
    case 'happy':
      return { name: Emotion.Happy, intensity: payload.intensity }
    case 'sad':
      return { name: Emotion.Sad, intensity: payload.intensity }
    case 'angry':
      return { name: Emotion.Angry, intensity: payload.intensity }
    case 'think':
      return { name: Emotion.Think, intensity: payload.intensity }
    case 'surprised':
      return { name: Emotion.Surprise, intensity: payload.intensity }
    case 'awkward':
      return { name: Emotion.Awkward, intensity: payload.intensity }
    case 'question':
      return { name: Emotion.Question, intensity: payload.intensity }
    case 'curious':
      return { name: Emotion.Curious, intensity: payload.intensity }
    case 'neutral':
      return { name: Emotion.Neutral, intensity: payload.intensity }
    default:
      return undefined
  }
}

chatHookCleanups.push(streamingControl.onSignal(async (signal) => {
  if (signal.type === 'act') {
    const act = normalizeActPayload(signal.payload)
    if (act.motion && stageModelRenderer.value === 'live2d') {
      // Facial expressions consume the same ACT independently. Natural-language
      // motion cues must not replace Idle with a group absent from this model.
      const motion = availableMotions.value.find(motion => motion.motionName.toLowerCase() === act.motion?.toLowerCase())
      if (motion)
        currentMotion.value = { group: motion.motionName }
      return
    }
    if (act.emotion) {
      const emotion = toStageEmotionPayload(act.emotion)
      if (!emotion)
        return

      // eslint-disable-next-line no-console
      console.debug('emotion detected', emotion)
      emotionsQueue.enqueue(emotion)
    }
    return
  }

  if (signal.type === 'delay') {
    // eslint-disable-next-line no-console
    console.debug('delay detected', signal.seconds)
    await sleep(signal.seconds * 1000)
  }
}))

// Play special token: plugin CALL, delay, or emotion.
async function playSpecialToken(
  special: string,
  options?: {
    turnId?: string
    intentId?: string
    streamId?: string
  },
) {
  await streamingControl.dispatchWith(special, {
    turnId: options?.turnId,
    intentId: options?.intentId,
    streamId: options?.streamId,
  })
}
const lipSyncNode = ref<AudioNode>()

async function playFunction(item: Parameters<Parameters<typeof createPlaybackManager<AudioBuffer>>[0]['play']>[0], signal: AbortSignal): Promise<void> {
  if (signal.aborted || speechMuted.value || !await authorizeZeno(item.intentId))
    throw new DOMException('Speech output inhibited', 'AbortError')
  if (!audioContext || !item.audio)
    return

  // Ensure audio context is resumed (browsers suspend it by default until user interaction)
  if (audioContext.state === 'suspended') {
    try {
      await audioContext.resume()
    }
    catch {
      return
    }
  }

  if (stageModelRenderer.value === 'live2d' && !lipSyncStarted.value) {
    // NOTICE: Playback can be triggered by non-chat speech intents, so initialize
    // the wLipSync graph here before connecting the AudioBufferSourceNode.
    setupAnalyser()
    await setupLipSync()
  }

  if (signal.aborted || speechMuted.value || !await authorizeZeno(item.intentId))
    throw new DOMException('Speech output inhibited', 'AbortError')
  if (memoryIntentRefs.has(item.intentId)) {
    // Hold this queue position until sync succeeds or the playback wait expires.
    if (memoryRecovering)
      await waitForMemoryReady(getMemoryConnection(), signal)
    if (memoryPlaybackBlocked || signal.aborted || speechMuted.value)
      throw new DOMException('Speech output inhibited', 'AbortError')
  }
  const source = audioContext.createBufferSource()
  const zenoAttempt = zenoAttempts.get(item.intentId)
  if (zenoAttempt)
    zenoAttempt.started = true
  const museAttempt = museAttempts.get(item.intentId)
  if (museAttempt)
    museAttempt.started = true
  currentAudioSource.value = source
  source.buffer = item.audio

  source.connect(audioContext.destination)
  if (audioAnalyser.value)
    source.connect(audioAnalyser.value)
  if (lipSyncNode.value)
    source.connect(lipSyncNode.value)

  return new Promise<void>((resolve) => {
    let settled = false
    const resolveOnce = () => {
      if (settled)
        return
      settled = true
      resolve()
    }

    const stopPlayback = () => {
      try {
        source.stop()
        source.disconnect()
      }
      catch {}
      if (currentAudioSource.value === source)
        currentAudioSource.value = undefined
      resolveOnce()
    }

    if (signal.aborted) {
      stopPlayback()
      return
    }

    signal.addEventListener('abort', stopPlayback, { once: true })
    source.onended = () => {
      signal.removeEventListener('abort', stopPlayback)
      stopPlayback()
    }

    try {
      source.start(0)
    }
    catch {
      stopPlayback()
    }
  })
}

const playbackManager = createPlaybackManager<AudioBuffer>({
  play: playFunction,
  maxVoices: 1,
  maxVoicesPerOwner: 1,
  overflowPolicy: 'queue',
  ownerOverflowPolicy: 'steal-oldest',
})

/**
 * Classifies chat auto-TTS voice usage before forwarding analytics to the server.
 */
function resolveStageVoiceType(): 'official_selected' | 'custom_configured' {
  return activeSpeechProvider.value === OFFICIAL_SPEECH_PROVIDER_ID || activeSpeechProvider.value === OFFICIAL_SPEECH_STREAMING_PROVIDER_ID ? 'official_selected' : 'custom_configured'
}

function usesIrodori(): boolean {
  return activeSpeechProvider.value === 'openai-compatible-audio-speech'
    && providerStore.getProviderConfig(activeSpeechProvider.value)?.model === 'irodori-tts'
}

const speechPipeline = createSpeechPipeline<AudioBuffer>({
  segmenter: (tokens, meta) => createTtsSegmentStream(tokens, meta, {
    sentenceChunking: usesIrodori() ? { minChars: 30, maxChars: 50, sentences: 2 } : undefined,
  }),
  tts: async (request, signal) => {
    if (!await authorizeZeno(request.intentId))
      return null
    if (signal.aborted)
      return null

    if (speechMuted.value)
      return null

    if (activeSpeechProvider.value === 'speech-noop')
      return null

    if (!activeSpeechProvider.value)
      return null

    // Streaming provider must NEVER reach this per-segment callback. The
    // streaming code path opens its own ws at `onBeforeMessageComposed`
    // and bypasses speech-pipeline entirely. If we got here while the
    // streaming provider is active, the open path failed (most often:
    // voice catalog hadn't finished loading when the user sent the
    // message). The old fallback would silently re-open a fresh ws per
    // segment — exactly the behavior the refactor is meant to delete.
    // Codex review MEDIUM #3: refuse loudly instead.
    if (resolveSpeechTransport(activeSpeechProvider.value) === 'bidirectional-ws') {
      console.warn('[Speech Pipeline] bidirectional-ws provider reached per-segment fallback', {
        reason: 'streaming session was not opened at intent start (voice unset?)',
        provider: activeSpeechProvider.value,
        segmentChars: request.text.length,
      })
      return null
    }

    const provider = await providersStore.getProviderInstance(activeSpeechProvider.value) as SpeechProviderWithExtraOptions<string, UnElevenLabsOptions>
    if (!provider) {
      console.error('Failed to initialize speech provider')
      return null
    }

    if (!request.text && !request.special)
      return null

    const providerConfig = providerStore.getProviderConfig(activeSpeechProvider.value)

    // For OpenAI Compatible providers, always use provider config for model and voice
    // since these are manually configured in provider settings
    let model = activeSpeechModel.value
    let voice = activeSpeechVoice.value

    if (activeSpeechProvider.value === 'openai-compatible-audio-speech') {
      // Always prefer provider config for OpenAI Compatible (user configured it there)
      if (providerConfig?.model) {
        model = providerConfig.model as string
      }
      else {
        // Fallback to default if not in provider config
        model = 'tts-1'
        console.warn('[Speech Pipeline] OpenAI Compatible: No model in provider config, using default', { provider: activeSpeechProvider.value })
      }

      if (providerConfig?.voice) {
        voice = {
          id: providerConfig.voice as string,
          name: providerConfig.voice as string,
          description: providerConfig.voice as string,
          previewURL: '',
          languages: [{ code: 'en', title: 'English' }],
          provider: activeSpeechProvider.value,
          gender: 'neutral',
        }
      }
      else {
        // Fallback to default if not in provider config
        voice = {
          id: 'alloy',
          name: 'alloy',
          description: 'alloy',
          previewURL: '',
          languages: [{ code: 'en', title: 'English' }],
          provider: activeSpeechProvider.value,
          gender: 'neutral',
        }
        console.warn('[Speech Pipeline] OpenAI Compatible: No voice in provider config, using default', { provider: activeSpeechProvider.value })
      }
    }

    if (!model || !voice)
      return null

    try {
      const speechRequest = speechStore.resolveSpeechInput({
        text: request.text,
        voice,
        providerConfig: {
          ...providerConfig,
          pitch: ssmlEnabled.value ? pitch.value : undefined,
        },
        forceSSML: ssmlEnabled.value,
        supportsSSML: speechStore.supportsSSML,
      })

      let synthesisProvider = provider
      if (usesIrodori()) {
        synthesisProvider = {
          ...provider,
          speech: (selectedModel, config) => ({
            ...provider.speech(selectedModel, config),
            irodori: { chunking_enabled: false },
          }),
        }
      }

      // Non-streaming providers only: synth via REST. Streaming provider
      // was already early-returned above; it owns its own ws path opened
      // in `onBeforeMessageComposed`.
      const res = await speechStore.speech(
        synthesisProvider,
        model,
        speechRequest.input,
        voice.id,
        speechRequest.providerConfig,
        {
          trigger: 'auto',
          source: 'chat_auto_tts',
          voice_type: resolveStageVoiceType(),
          ...(request.turnId != null && { turn_id: request.turnId }),
        },
      )

      if (signal.aborted || !res || res.byteLength === 0)
        return null

      const audioBuffer = await audioContext.decodeAudioData(res)
      return audioBuffer
    }
    catch (err) {
      // Surface the error with context. Pipeline still drops the segment
      // (returning null) so the conversation keeps going, but operators see
      // the failure in devtools instead of silent truncation. Streaming
      // failures (truncated session, network drop, billing rejection) now
      // produce visible diagnostic lines — see codex review item #6.
      if (!signal.aborted) {
        console.error('[Speech Pipeline] tts() failed', {
          provider: activeSpeechProvider.value,
          model,
          voice: voice?.id,
          error: memoryTracesProtected() ? 'speech request failed' : err,
        })
      }
      return null
    }
  },
  playback: playbackManager,
})

let currentSession: StageTtsSession | null = null

initIOTracer()
useIOTraceBridge(speechPipeline)
const speechHostReady = speechRuntimeStore.registerHost(speechPipeline)
void getOptionalMemoryConnection()?.registerSpeechHost(async (request) => {
  for (const referenceId of request.referenceIds) {
    if (currentSession && memoryIntentRefs.get(currentSession.intentId) === referenceId)
      currentSession.cancel('memory-stopped')
    if (!await speechPipeline.stopOwner(referenceId))
      return false
  }
  return true
}, async (input) => {
  if (input.type === 'start') {
    markPrivateSpeechTurn(input.turnId)
    currentSession?.cancel('memory-attempt-start')
    currentSession = null
    if (speechMuted.value || !activeSpeechProvider.value || activeSpeechProvider.value === 'speech-noop' || resolveSpeechTransport(activeSpeechProvider.value) === 'bidirectional-ws') {
      reportMemory(input.referenceId, { kind: 'audio-unavailable', reason: speechMuted.value ? 'muted' : resolveSpeechTransport(activeSpeechProvider.value) === 'bidirectional-ws' ? 'streaming_unsupported' : 'noop' })
      reportMemory(input.referenceId, { kind: 'speech-complete' })
      return true
    }
    setupAnalyser()
    await setupLipSync()
    currentSession = openTtsSession(input.turnId, input.referenceId)
    memoryIntentRefs.set(currentSession.intentId, input.referenceId)
    return true
  }
  if (input.type === 'special' && input.text && (!currentSession || memoryIntentRefs.get(currentSession.intentId) !== input.referenceId))
    await playSpecialToken(input.text)
  if (!currentSession || memoryIntentRefs.get(currentSession.intentId) !== input.referenceId)
    return speechMuted.value || !activeSpeechProvider.value || activeSpeechProvider.value === 'speech-noop' || resolveSpeechTransport(activeSpeechProvider.value) === 'bidirectional-ws'
  if (input.type === 'literal' && input.text) {
    currentSession.appendText(input.text)
  }
  else if (input.type === 'special' && input.text) {
    currentSession.appendSpecial(input.text)
  }
  else if (input.type === 'end') {
    currentSession.finishInput()
    currentSession.end()
  }
  return true
}).then((dispose) => {
  stopMemorySpeechHost = dispose
}).catch(() => undefined)

onUnmounted(() => {
  void stopMemorySpeechHost?.().catch(() => undefined)
})

speechPipeline.on('onTtsRequest', (request) => {
  const referenceId = memoryIntentRefs.get(request.intentId)
  if (!referenceId)
    return
  memoryTtsStarts.set(request.segmentId, performance.now())
  reportMemory(referenceId, { kind: 'tts-request', key: request, text: request.text })
})
speechPipeline.on('onTtsResult', (result) => {
  const started = memoryTtsStarts.get(result.segmentId)
  memoryTtsStarts.delete(result.segmentId)
  reportMemory(memoryIntentRefs.get(result.intentId), { kind: 'tts-result', key: result, elapsedMs: started === undefined ? 0 : performance.now() - started })
})
speechPipeline.on('onTtsUnavailable', ({ request }) => {
  const referenceId = memoryIntentRefs.get(request.intentId)
  if (!referenceId)
    return
  void speechPipeline.stopOwner(referenceId).then((stopped) => {
    if (stopped)
      reportMemory(referenceId, { kind: 'audio-unavailable', reason: speechMuted.value ? 'muted' : activeSpeechProvider.value === 'speech-noop' ? 'noop' : 'synthesis_failed' })
  })
})
speechPipeline.on('onSpeechRequestsComplete', event => reportMemory(memoryIntentRefs.get(event.intentId), { kind: 'speech-complete' }))
speechPipeline.on('onPlaybackStart', ({ item }) => reportMemory(memoryIntentRefs.get(item.intentId), { kind: 'playback-start', key: item }))
speechPipeline.on('onPlaybackEnd', ({ item }) => reportMemory(memoryIntentRefs.get(item.intentId), { kind: 'playback-end', key: item }))
speechPipeline.on('onPlaybackInterrupt', ({ item }) => reportMemory(memoryIntentRefs.get(item.intentId), { kind: 'playback-interrupt', key: item }))
speechPipeline.on('onPlaybackReject', ({ item }) => reportMemory(memoryIntentRefs.get(item.intentId), { kind: 'playback-fail', key: item }))
speechPipeline.on('onIntentEnd', intentId => reportMemory(memoryIntentRefs.get(intentId), { kind: 'intent-end', intentId }))
speechPipeline.on('onIntentCancel', ({ intentId }) => reportMemory(memoryIntentRefs.get(intentId), { kind: 'intent-interrupted', intentId }))

speechPipeline.on('onSpecial', (segment) => {
  if (segment.special) {
    void playSpecialToken(segment.special, {
      turnId: segment.turnId,
      intentId: segment.intentId,
      streamId: segment.streamId,
    })
  }
})

speechPipeline.on('onIntentStart', (intentId) => {
  expressionSpeechActivity.add(`input:${intentId}`)
})
speechPipeline.on('onIntentEnd', (intentId) => {
  expressionSpeechActivity.delete(`input:${intentId}`)
})
speechPipeline.on('onIntentCancel', ({ intentId }) => {
  expressionSpeechActivity.delete(`input:${intentId}`)
})

speechPipeline.on('onTurnEnd', (turnId) => {
  streamingControl.completeTurn(turnId)
})

speechPipeline.on('onTurnCancel', ({ turnId }) => {
  streamingControl.cancelTurn(turnId)
})

function resetSpeakingState() {
  nowSpeaking.value = false
  mouthOpenSize.value = 0
}

bindSpeakingStateToPlaybackManager(playbackManager, {
  setSpeaking: (speaking) => {
    if (!speaking)
      resetSpeakingState()
    else
      nowSpeaking.value = true
  },
  onStart: ({ item }) => {
    expressionSpeechActivity.add(`audio:${item.id}`)
    // NOTICE: postCaption and postPresent may throw errors if the BroadcastChannel is closed
    // (e.g., when navigating away from the page). We wrap these in try-catch to prevent
    // breaking playback when the channel is unavailable.
    assistantCaption.value += ` ${item.text}`
    try {
      postCaption({ type: 'caption-assistant', text: item.text })
    }
    catch {
      // BroadcastChannel may be closed - don't break playback
    }
    try {
      postPresent({ type: 'assistant-append', text: item.text })
    }
    catch {
      // BroadcastChannel may be closed - don't break playback
    }
  },
})

playbackManager.onEnd(({ item }) => expressionSpeechActivity.delete(`audio:${item.id}`))
playbackManager.onInterrupt(({ item }) => expressionSpeechActivity.delete(`audio:${item.id}`))
playbackManager.onReject(({ item }) => expressionSpeechActivity.delete(`audio:${item.id}`))

function startLipSyncLoop() {
  if (lipSyncLoopId.value)
    return

  const tick = () => {
    if (!nowSpeaking.value || !live2dLipSync.value) {
      mouthOpenSize.value = 0
    }
    else {
      mouthOpenSize.value = live2dLipSync.value.getMouthOpen()
    }
    lipSyncLoopId.value = requestAnimationFrame(tick)
  }

  lipSyncLoopId.value = requestAnimationFrame(tick)
}

function stopLipSyncLoop() {
  if (lipSyncLoopId.value) {
    cancelAnimationFrame(lipSyncLoopId.value)
    lipSyncLoopId.value = undefined
  }

  mouthOpenSize.value = 0
}

function resetLive2dLipSync() {
  stopLipSyncLoop()

  try {
    lipSyncNode.value?.disconnect()
  }
  catch {

  }

  lipSyncNode.value = undefined
  live2dLipSync.value = undefined
  lipSyncStarted.value = false
}

function syncLipSyncLoop() {
  if (stageModelRenderer.value === 'live2d' && !props.paused && lipSyncStarted.value) {
    startLipSyncLoop()
    return
  }

  stopLipSyncLoop()
}

async function setupLipSync() {
  if (stageModelRenderer.value !== 'live2d') {
    resetLive2dLipSync()
    return
  }

  if (lipSyncStarted.value)
    return

  try {
    const lipSync = await createLive2DLipSync(audioContext, wlipsyncProfile as Profile, live2dLipSyncOptions)
    live2dLipSync.value = lipSync
    lipSyncNode.value = lipSync.node
    await audioContext.resume()
    lipSyncStarted.value = true
    syncLipSyncLoop()
  }
  catch (error) {
    resetLive2dLipSync()
    console.error('Failed to setup Live2D lip sync', error)
  }
}

function setupAnalyser() {
  if (!audioAnalyser.value) {
    audioAnalyser.value = audioContext.createAnalyser()
  }
}

// One TTS session per LLM intent. The active provider determines which
// adapter `createStageTtsSession` returns: the segmenter-based adapter for
// every non-streaming provider, or the bidirectional WebSocket adapter
// for the official streaming provider. Stage.vue intentionally does NOT
// branch on provider id anywhere below — the factory is the single
// decision point. See `packages/stage-ui/src/libs/speech/tts-session.ts`.

function settleZeno(intentId: string) {
  const attempt = zenoAttempts.get(intentId)
  if (attempt?.done && playbackManager.isIdleForIntent(intentId))
    attempt.finish(attempt.failed ? (attempt.started ? 'unknown' : 'failed') : attempt.started ? 'spoken' : 'failed')
}

async function stopZeno() {
  zenoSynthesis?.abort()
  zenoSession?.cancel('zeno-cancelled')
  for (const [intentId, attempt] of zenoAttempts) {
    await speechPipeline.stopOwner(`zeno:${attempt.request.claim.delivery.attempt_id}`)
    playbackManager.stopByIntent(intentId, 'zeno-cancelled')
    attempt.finish(attempt.started ? 'unknown' : 'suppressed')
  }
  zenoSession = undefined
}

function stopSpeechOutput(reason: string) {
  void stopZeno()
  void stopMuse(reason)
  currentSession?.cancel(reason)
  currentSession = null
  speechPipeline.stopAll(reason)
  playbackManager.stopAll(reason)
  expressionSpeechActivity.clear()
  resetAssistantSpeechSurface(reason)
}

/**
 * Resolves the official streaming TTS model for the current Stage session.
 */
function resolveStreamingSessionModel(): string | null {
  const activeModel = activeSpeechModel.value as string | undefined
  const sessionModel = activeModel?.includes('/')
    ? activeModel
    : providersStore.getDefaultModelForProvider(OFFICIAL_SPEECH_STREAMING_PROVIDER_ID)
  if (!sessionModel?.includes('/'))
    return null
  return sessionModel
}

function buildStreamingSnapshot(turnId: string): StreamingSessionSnapshot | null {
  if (speechMuted.value)
    return null

  // Snapshotted once per session, so a mid-session provider/voice swap
  // does not corrupt an in-flight session — the watcher below detects
  // changes and tears down explicitly. Returns `null` when streaming
  // can't be opened (no voice picked, no audioContext, no model);
  // `createStageTtsSession` falls back to the segmenter adapter in that
  // case, which is the right behaviour for the rest of the providers too.
  const voiceId = activeSpeechVoice.value?.id
  if (!voiceId)
    return null
  // Resolve the concrete streaming model id. The active speech model is only
  // valid here when it carries the `<backend>/<api_resource_id>` shape the ws
  // upstream expects — the HTTP TTS `auto` alias (and an empty selection after
  // a provider switch) must NOT reach the bridge, so fall back to the
  // server-curated default instead of a hardcoded id. Returns null (segmenter
  // fallback) when neither resolves, rather than guessing a resource id.
  const sessionModel = resolveStreamingSessionModel()
  if (!sessionModel)
    return null
  const apiResourceId = sessionModel.split('/', 2)[1]
  // TTS 2.0 / ICL 2.0 ship subtitles asynchronously relative to audio
  // (per the wire spec), so chunk-on-sentence-end would drop frames.
  // Buffer the entire session and decode at session.finished instead.
  const bufferEntireSession = apiResourceId.startsWith('seed-tts-2.0') || apiResourceId.startsWith('seed-icl-2.0')
  return {
    model: sessionModel,
    voice: voiceId,
    voiceType: resolveStageVoiceType(),
    turnId,
    bufferEntireSession,
    extraBody: {
      api_resource_id: apiResourceId,
      audio: { sample_rate: 24000, bit_rate: 64000 },
    },
    ownerId: activeCardId.value,
    onImmediateSpecial: special => playSpecialToken(special, { turnId }),
  }
}

function resolveSpeechTransport(providerId: string | null | undefined): SpeechTransport | undefined {
  if (!providerId)
    return undefined
  // Read straight from the unified ProviderDefinition registry — keeps the
  // factory transport-agnostic and lets a new provider opt into streaming
  // by setting `capabilities.speech.transport: 'bidirectional-ws'` in its
  // own `defineProvider` call (no Stage / factory edits needed).
  return getDefinedProvider(providerId)?.capabilities?.speech?.transport
}

function openTtsSession(turnId: string, ownerId = activeCardId.value): StageTtsSession {
  // A session must only clear the module-level `currentSession` if it IS that session. The previous
  // code cleared it whenever any `stream-` session completed, which is unsafe once sessions exist that
  // are not assigned to `currentSession` (e.g. one-off read-aloud sessions): one of those finishing
  // would null a still-active chat session and drop the rest of the reply. Capture the session and
  // compare identity; the `stream-` guard is preserved so segmenter sessions still don't self-clear.
  let session: StageTtsSession | null = null
  const clearIfActive = () => {
    if (session)
      expressionSpeechActivity.delete(`input:${session.intentId}`)
    if (session && currentSession === session && session.intentId.startsWith('stream-'))
      currentSession = null
  }
  session = createStageTtsSession<AudioBuffer>({
    transport: resolveSpeechTransport(activeSpeechProvider.value),
    streaming: () => buildStreamingSnapshot(turnId),
    audioContext,
    playbackManager: {
      schedule: (item) => {
        expressionSpeechActivity.add(`audio:${item.id}`)
        playbackManager.schedule(item)
      },
      stopByIntent: playbackManager.stopByIntent,
    },
    openIntent: opts => speechRuntimeStore.openIntent(opts),
    intentOptions: () => ({
      turnId,
      ownerId,
      priority: ownerId.startsWith('zeno:') || ownerId.startsWith('muse:') ? 'low' : 'normal',
      behavior: 'queue',
    }),
    hooks: {
      onError: (err) => {
        const attempt = session && zenoAttempts.get(session.intentId)
        if (attempt) {
          attempt.failed = true
          attempt.done = true
          settleZeno(session!.intentId)
        }
        const museAttempt = session && museAttempts.get(session.intentId)
        if (museAttempt) {
          museAttempt.failed = true
          museAttempt.done = true
          settleMuse(session!.intentId)
        }
        console.error('[Speech Pipeline] streaming session error', {
          provider: activeSpeechProvider.value,
          model: activeSpeechModel.value,
          error: memoryTracesProtected() ? 'speech request failed' : err,
        })
        // Drop the failed session so no further audio is queued, but let the
        // playback manager keep draining already-queued audio and emit its own
        // terminal events. Calling resetSpeakingState() here would force the
        // mouth shut while audio is still playing.
        clearIfActive()
      },
      onDone: () => {
        const attempt = session && zenoAttempts.get(session.intentId)
        if (attempt) {
          attempt.done = true
          settleZeno(session!.intentId)
        }
        const museAttempt = session && museAttempts.get(session.intentId)
        if (museAttempt) {
          museAttempt.done = true
          settleMuse(session!.intentId)
        }
        clearIfActive()
      },
    },
  })
  expressionSpeechActivity.add(`input:${session.intentId}`)
  return session
}

watch(latestStopRequest, (request) => {
  if (!request)
    return

  stopSpeechOutput(request.reason)
})

watch(speechMuted, (muted) => {
  if (muted)
    stopSpeechOutput('muted')
}, { immediate: true })

chatHookCleanups.push(onBeforeMessageComposed(async (_message, context) => {
  zenoChatSessionId = context.sessionId
  zenoConversationBusy.value = true
  await stopZeno()
  await stopMuse('user-message')
  await publishZenoHost()
  expressionSpeechActivity.clear()
  playbackManager.stopAll('new-message')
  resetAssistantSpeechSurface('new-message')

  currentSession?.cancel('new-message')
  currentSession = null

  if (speechMuted.value || memoryStore.snapshot.profile.enabled)
    return

  setupAnalyser()
  await setupLipSync()
  currentSession = openTtsSession(context.turnId)
}))

chatHookCleanups.push(onBeforeSend(async () => {
  if (availableMotions.value.some(motion => motion.motionName === EmotionThinkMotionName))
    currentMotion.value = { group: EmotionThinkMotionName }
}))

chatHookCleanups.push(onTokenLiteral(async (literal, context) => {
  if (context.requestContextId)
    return
  currentSession?.appendText(literal)
}))

chatHookCleanups.push(onTokenSpecial(async (special, context) => {
  if (context.requestContextId)
    return
  // Muting speech must not suppress non-audio signals such as emotion, motion,
  // delay, or plugin calls that normally travel through the TTS session.
  if (speechMuted.value) {
    await playSpecialToken(special, { turnId: context.turnId })
    return
  }

  currentSession?.appendSpecial(special)
}))

chatHookCleanups.push(onStreamEnd(async (context) => {
  if (context.requestContextId)
    return
  currentSession?.finishInput()
}))

chatHookCleanups.push(onAssistantResponseEnd(async (_message, context) => {
  zenoConversationBusy.value = false
  void publishZenoHost()
  if (context.requestContextId)
    return
  currentSession?.end()
  // Streaming sessions null-out via the onDone hook; segmenter sessions
  // stay around until the next `onBeforeMessageComposed` cancels them
  // (the segmenter pipeline's IntentHandle.end is idempotent and
  // ResourceMessages still arrive after end() — clearing here would
  // race with the pipeline's own cleanup). Keep the ref pointing at
  // the just-ended session; it costs nothing and the next message
  // replaces it.
  // const res = await embed({
  //   ...transformersProvider.embed('Xenova/nomic-embed-text-v1'),
  //   input: message,
  // })

  // await db.value?.execute(`INSERT INTO memory_test (vec) VALUES (${JSON.stringify(res.embedding)});`)
}))

// Mid-session provider / voice / model swaps would otherwise keep feeding
// tokens to the OLD adapter (segmenter for the new provider, or stale ws
// for the streaming provider). Cancel the active session so the next LLM
// token after the swap falls through `currentSession?.` cleanly (silent
// drop is acceptable — we don't try to fork-replay text into a new
// adapter with potentially different voice/model).
watch(
  [activeSpeechProvider, () => activeSpeechVoice.value?.id, activeSpeechModel],
  ([provider, voiceId, model], [prevProvider, prevVoiceId, prevModel]) => {
    if (!currentSession)
      return
    if (provider === prevProvider && voiceId === prevVoiceId && model === prevModel)
      return
    console.warn('[Speech Pipeline] provider/voice/model changed mid-session, tearing down', {
      provider,
      prevProvider,
      voiceId,
      prevVoiceId,
      model,
      prevModel,
    })
    currentSession.cancel('provider-or-voice-changed')
    currentSession = null
  },
)

// Resume audio context on first user interaction (browser requirement)
let audioContextResumed = false
function resumeAudioContextOnInteraction() {
  if (audioContextResumed || !audioContext)
    return
  audioContextResumed = true
  audioContext.resume().catch(() => {
    // Ignore errors - audio context will be resumed when needed
  })
}

// Add event listeners for user interaction
if (typeof window !== 'undefined') {
  const events = ['click', 'touchstart', 'keydown']
  events.forEach((event) => {
    window.addEventListener(event, resumeAudioContextOnInteraction, { once: true, passive: true })
  })
}

onMounted(async () => {
  await getDb() // stub for future update
})

watch([stageModelRenderer, () => props.paused], ([renderer]) => {
  if (renderer === 'godot') {
    componentState.value = 'mounted'
  }

  if (renderer !== 'live2d') {
    resetLive2dLipSync()
    return
  }

  syncLipSyncLoop()
}, { immediate: true })

function canvasElement() {
  if (stageModelRenderer.value === 'live2d')
    return live2dSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'vrm')
    return vrmViewerRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'spine')
    return spineSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'tachie')
    return tachieSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'mmd')
    return mmdSceneRef.value?.canvasElement()
}

function readRenderTargetRegionAtClientPoint(clientX: number, clientY: number, radius: number) {
  if (stageModelRenderer.value !== 'vrm')
    return null

  return vrmViewerRef.value?.readRenderTargetRegionAtClientPoint?.(clientX, clientY, radius) ?? null
}

async function captureCharacterFrame() {
  if (stageModelRenderer.value === 'live2d')
    return live2dSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'vrm')
    return vrmViewerRef.value?.captureFrame()
  if (stageModelRenderer.value === 'spine')
    return spineSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'tachie')
    return tachieSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'mmd')
    return mmdSceneRef.value?.captureFrame()
}

onUnmounted(() => {
  disposeExpressionHost()
  disposePlaybackStateHandler()
  resetLive2dLipSync()
  chatHookCleanups.forEach(dispose => dispose?.())
  viewUpdateCleanups.forEach(dispose => dispose?.())
  // Tear down any in-flight TTS session (segmenter or streaming) and
  // drain playback. Without this, a still-open streaming ws keeps
  // feeding sentences into a playbackManager whose listeners still
  // mutate component refs (caption / nowSpeaking). Codex review: HIGH
  // #1 + MEDIUM #5.
  currentSession?.cancel('unmount')
  currentSession = null
  playbackManager.stopAll('unmount')
})

defineExpose({
  canvasElement,
  /**
   * The frame already carries the scene: every renderer paints it into the canvas it
   * draws to, so what comes back is the whole picture.
   */
  captureFrame: captureCharacterFrame,
  readRenderTargetRegionAtClientPoint,
  setExpression: async (expression: string, intensity = 1) => {
    if (stageModelRenderer.value === 'vrm') {
      await vrmViewerRef.value?.setExpression(expression, intensity)
    }
  },
})
async function publishZenoHost() {
  if (!zenoConnection)
    return
  const speechState = speechMuted.value || userSpeechState.value === 'unknown'
    ? 'unknown'
    : zenoBlocked.value ? 'busy' : 'idle'
  try {
    await zenoConnection.command({ kind: 'host', state: {
      active: speechRuntimeStore.isHost(),
      characterId: String(zenoCharacterVersion),
      speechState,
    } })
  }
  catch {
    // Zeno disconnects cannot cancel an ordinary AIRI conversation.
  }
}

async function speakZeno(request: ZenoSpeechRequest): Promise<ZenoSpeechResult> {
  await stopZeno()
  const connection = zenoConnection
  if (!connection || speechMuted.value || zenoBlocked.value)
    return 'suppressed'
  zenoGeneration = request.generation
  const controller = new AbortController()
  zenoSynthesis = controller
  const sessionId = zenoChatSessionId && chatSessions.getSessionMessagesIfLoaded(zenoChatSessionId)
    ? zenoChatSessionId
    : await chatSessions.ensureCurrentSession()
  if (!sessionId || controller.signal.aborted)
    return 'suppressed'
  const sessionGeneration = chatSessions.getSessionGeneration(sessionId)
  const text = await notificationSpeech(JSON.stringify({
    name: activeCard.value?.name,
    personality: activeCard.value?.personality,
    description: activeCard.value?.description,
    systemPrompt: activeCard.value?.systemPrompt,
  }), request.claim, controller.signal)
  if (controller.signal.aborted || speechMuted.value || zenoBlocked.value)
    return 'suppressed'
  const authorized = await connection.authorize(request.claim.delivery.attempt_id!, request.generation)
  if (connection !== zenoConnection || controller.signal.aborted || speechMuted.value || zenoBlocked.value || !authorized) {
    return 'suppressed'
  }
  // Leave time for the result report before Zeno expires this delivery attempt.
  const remaining = Date.parse(request.claim.delivery.lease_until ?? '') - Date.now() - 1000
  if (!(remaining > 0))
    return 'suppressed'
  if (sessionGeneration !== chatSessions.getSessionGeneration(sessionId) || !chatSessions.getSessionMessagesIfLoaded(sessionId))
    return 'suppressed'
  const message = notificationMessage(request.claim, text)
  if (!chatSessions.getSessionMessages(sessionId).some(item => item.id === message.id))
    chatSessions.appendSessionMessage(sessionId, message)
  const session = openTtsSession(`zeno:${request.claim.delivery.attempt_id}`, `zeno:${request.claim.delivery.attempt_id}`)
  zenoSession = session
  markPrivateSpeechTurn(session.intentId)
  zenoKnownIntents.add(session.intentId)
  return new Promise<ZenoSpeechResult>((resolve) => {
    const timer = setTimeout(() => {
      if (zenoSession === session)
        void stopZeno()
    }, remaining)
    const finish = (result: ZenoSpeechResult) => {
      if (!zenoAttempts.delete(session.intentId))
        return
      clearTimeout(timer)
      session.end()
      if (zenoSession === session)
        zenoSession = undefined
      resolve(result)
    }
    zenoAttempts.set(session.intentId, { request, started: false, done: false, failed: false, finish })
    session.appendText(text)
    session.finishInput()
    session.end()
  })
}

// Segmentation can finish before any synthesized audio reaches playback.
speechPipeline.on('onIntentEnd', (intentId) => {
  const attempt = zenoAttempts.get(intentId)
  if (attempt) {
    attempt.done = true
    settleZeno(intentId)
  }
  const museAttempt = museAttempts.get(intentId)
  if (museAttempt) {
    museAttempt.done = true
    settleMuse(intentId)
  }
})
speechPipeline.on('onTtsUnavailable', ({ request }) => {
  const attempt = zenoAttempts.get(request.intentId)
  if (attempt)
    attempt.failed = true
  const museAttempt = museAttempts.get(request.intentId)
  if (museAttempt) {
    museAttempt.failed = true
    museAttempt.unavailable = true
    queueMicrotask(() => settleMuse(request.intentId))
  }
})
playbackManager.onEnd(({ item }) => {
  queueMicrotask(() => {
    settleZeno(item.intentId)
    settleMuse(item.intentId)
  })
})
playbackManager.onInterrupt(({ item }) => {
  const attempt = zenoAttempts.get(item.intentId)
  if (attempt)
    attempt.finish(attempt.started ? 'unknown' : 'suppressed')
  const museAttempt = museAttempts.get(item.intentId)
  if (museAttempt)
    museAttempt.finish('suppressed')
})
playbackManager.onReject(({ item }) => {
  const attempt = zenoAttempts.get(item.intentId)
  if (attempt) {
    attempt.failed = true
    queueMicrotask(() => settleZeno(item.intentId))
  }
  const museAttempt = museAttempts.get(item.intentId)
  if (museAttempt) {
    museAttempt.failed = true
    queueMicrotask(() => settleMuse(item.intentId))
  }
})

function settleMuse(intentId: string) {
  const attempt = museAttempts.get(intentId)
  if (!attempt)
    return
  if (attempt.done && playbackManager.isIdleForIntent(intentId)) {
    if (attempt.started && !attempt.failed)
      attempt.finish('spoken')
    else if (attempt.started)
      attempt.finish('suppressed')
    else
      attempt.finish('displayed_only')
  }
  else if (attempt.unavailable && !attempt.started && playbackManager.isIdleForIntent(intentId)) {
    attempt.finish('displayed_only')
  }
}

async function stopMuse(reason = 'muse-cancelled') {
  const muteStop = reason === 'muted' || (reason === 'host-stop' && speechMuted.value)
  for (const controller of museWaitControllers)
    controller.abort(muteStop ? 'muted' : reason)
  museWaitControllers.clear()
  museSession?.cancel(reason)
  for (const [intentId, attempt] of Array.from(museAttempts.entries())) {
    await speechPipeline.stopOwner(`muse:${attempt.deliveryId}`)
    playbackManager.stopByIntent(intentId, reason)
    attempt.finish('suppressed')
  }
  museSession = undefined
}

async function speakMuse(delivery: MuseSpeakDelivery) {
  const waitController = new AbortController()
  museWaitControllers.add(waitController)

  try {
    return await speakMuseDelivery(delivery, {
      isMuted: () => speechMuted.value,
      isBusy: () => chatSending.value || zenoConversationBusy.value || userSpeechState.value === 'busy' || expressionSpeechActivity.size > 0 || museActiveCount.value > 0,
      subscribeAvailability: (listener) => {
        return watch(
          [speechMuted, chatSending, zenoConversationBusy, userSpeechState, () => expressionSpeechActivity.size, museActiveCount],
          () => listener(),
          { flush: 'sync' },
        )
      },
      applyEmotion: emotion => emotionsQueue.enqueue(emotion),
      appendChatMessage: async (message) => {
        const activeId = chatSessions.activeSessionId
        const sessionId = activeId && chatSessions.getSessionMessagesIfLoaded(activeId)
          ? activeId
          : await chatSessions.ensureCurrentSession()
        if (!sessionId)
          return
        const messages = chatSessions.getSessionMessagesIfLoaded(sessionId)
        if (!messages)
          return
        if (!messages.some(item => item.id === message.id))
          chatSessions.appendSessionMessage(sessionId, message)
      },
      isTtsAvailable: () => Boolean(activeSpeechProvider.value && activeSpeechProvider.value !== 'speech-noop'),
      speak: async (target, signal) => {
        if (signal.aborted || speechMuted.value)
          return 'suppressed'
        setupAnalyser()
        await setupLipSync()
        if (signal.aborted || speechMuted.value)
          return 'suppressed'
        const session = openTtsSession(`muse:${target.deliveryId}`, `muse:${target.deliveryId}`)
        museSession = session
        markPrivateSpeechTurn(session.intentId)
        return await new Promise<MuseSpeakOutcome>((resolve) => {
          const onAbort = () => {
            void speechPipeline.stopOwner(`muse:${target.deliveryId}`).catch(() => undefined)
            session.cancel('muse-cancelled')
            playbackManager.stopByIntent(session.intentId, 'muse-cancelled')
            museAttempts.get(session.intentId)?.finish('suppressed')
          }
          const finish = (outcome: MuseSpeakOutcome) => {
            if (!museAttempts.delete(session.intentId))
              return
            museActiveCount.value = museAttempts.size
            signal.removeEventListener('abort', onAbort)
            session.end()
            if (museSession === session)
              museSession = undefined
            resolve(outcome)
          }
          museAttempts.set(session.intentId, {
            deliveryId: target.deliveryId,
            started: false,
            done: false,
            failed: false,
            unavailable: false,
            finish,
          })
          museActiveCount.value = museAttempts.size
          signal.addEventListener('abort', onAbort, { once: true })
          if (signal.aborted) {
            onAbort()
            return
          }
          session.appendText(target.text)
          session.finishInput()
          session.end()
        })
      },
    }, { signal: waitController.signal })
  }
  finally {
    museWaitControllers.delete(waitController)
  }
}

function resolveMuseSpeechState(): MuseSpeechState {
  if (chatSending.value || zenoConversationBusy.value || userSpeechState.value === 'busy' || expressionSpeechActivity.size > 0 || museActiveCount.value > 0)
    return 'busy'
  return userSpeechState.value === 'unknown' ? 'unknown' : 'idle'
}

const activeMuseCharacterId = computed(() =>
  resolveMuseCharacterId(selectedCardId.value, memoryStore.snapshot.profile.cardBindings),
)

async function publishMuseHost() {
  if (!museConnection)
    return
  try {
    await museConnection.command({
      kind: 'set-speech-state',
      speechState: resolveMuseSpeechState(),
      activeCharacterId: activeMuseCharacterId.value,
    })
  }
  catch {
    // Keep local stage playback independent from bridge connectivity.
  }
}

let stopMuseHost: (() => void) | undefined
const stopMuseConnection = observeMuseBridgeConnection((connection) => {
  stopMuseHost?.()
  stopMuseHost = undefined
  museConnection = connection
  if (!connection)
    return
  void speechHostReady.then(() => {
    if (museConnection !== connection || !speechRuntimeStore.isHost())
      return
    stopMuseHost = connection.registerSpeechHost(speakMuse, () => stopMuse('host-stop'))
    void publishMuseHost()
  })
})
watch([activeMuseCharacterId, chatSending, zenoConversationBusy, userSpeechState, () => expressionSpeechActivity.size, museActiveCount], () => {
  void publishMuseHost()
})

let stopZenoHost: (() => void) | undefined
const stopZenoConnection = observeZenoConnection((connection) => {
  stopZenoHost?.()
  zenoConnection = connection
  if (!connection)
    return
  void speechHostReady.then(() => {
    if (zenoConnection !== connection || !speechRuntimeStore.isHost())
      return
    stopZenoHost = connection.registerSpeechHost(speakZeno, stopZeno)
    void publishZenoHost()
  })
})
watch([activeCard, activeSpeechProvider, activeSpeechModel, activeSpeechVoice, zenoBlocked, speechMuted], () => {
  if (zenoBlocked.value)
    void stopZeno()
  void publishZenoHost()
})
watch([activeCard, activeSpeechProvider, activeSpeechModel, activeSpeechVoice], () => {
  zenoChatSessionId = undefined
  zenoCharacterVersion++
  void stopZeno().then(publishZenoHost)
}, { flush: 'sync' })
onUnmounted(() => {
  void zenoConnection?.command({ kind: 'host', state: { active: false, characterId: String(zenoCharacterVersion), speechState: 'unknown' } }).catch(() => undefined)
  stopZenoConnection()
  stopZenoHost?.()
  void stopZeno()
  void museConnection?.command({ kind: 'set-speech-state', speechState: 'unknown' }).catch(() => undefined)
  stopMuseConnection()
  stopMuseHost?.()
  void stopMuse('unmount')
})
</script>

<template>
  <div relative h-full w-full>
    <div relative h-full w-full>
      <Live2DScene
        v-if="stageModelRenderer === 'live2d' && showStage"
        ref="live2dSceneRef"
        v-model:state="componentState"
        :presence="presenceBubble"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :background-url="activeBackgroundUrl"
        :cursor-position="cursorPosition"
        :mouth-open-size="mouthOpenSize"
        :now-speaking="nowSpeaking"
        :paused="paused"
        :theme-colors-hue="themeColorsHue"
        :theme-colors-hue-dynamic="themeColorsHueDynamic"
        :live2d-shadow-enabled="live2dShadowEnabled"
        :live2d-max-fps="live2dMaxFps"
        :live2d-render-scale="live2dRenderScale"
        @error="handleStageRenderError"
      />
      <ThreeScene
        v-if="stageModelRenderer === 'vrm' && showStage"
        ref="vrmViewerRef"
        v-model:state="componentState"
        :presence="presenceBubble"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full" h-full w-full flex-1
        :model-id="stageModelSelected"
        :model-src="stageModelSelectedUrl"
        :cursor-position="cursorPosition"
        :idle-animation="animations.idleLoop.toString()"
        :paused="paused"
        :show-axes="stageViewControlsEnabled"
        :enable-orbit-controls="props.enableOrbitControls"
        :audio-context="audioContext"
        :current-audio-source="currentAudioSource"
        @error="reportStageRenderError"
        @vrm-interact="onVRMInteract"
      />
      <SpineScene
        v-if="stageModelRenderer === 'spine' && showStage"
        ref="spineSceneRef"
        v-model:state="componentState"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :premultiplied-alpha="spinePremultipliedAlpha"
        :default-mix-duration="spineDefaultMixDuration"
        :idle-animation-enabled="spineIdleAnimationEnabled"
        :max-fps="spineMaxFps"
        :render-scale="spineRenderScale"
        @error="reportStageRenderError"
      />
      <TachieScene
        v-if="stageModelRenderer === 'tachie' && showStage"
        ref="tachieSceneRef"
        v-model:state="componentState"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :theme-colors-hue="themeColorsHue"
        :theme-colors-hue-dynamic="themeColorsHueDynamic"
        @error="reportStageRenderError"
      />
      <MMDScene
        v-if="stageModelRenderer === 'mmd' && showStage"
        ref="mmdSceneRef"
        v-model:state="componentState"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :cursor-position="cursorPosition"
        :enable-orbit-controls="props.enableOrbitControls"
        :audio-context="audioContext"
        :current-audio-source="currentAudioSource"
        @error="reportStageRenderError"
      />
      <div
        v-if="stageModelRenderer === 'godot'"
        :class="[
          'h-full w-full',
          'flex items-center justify-center',
          'px-4 py-6',
        ]"
      >
        <div
          :class="[
            'w-96 max-w-full',
            'min-h-32',
            'flex items-center justify-center',
          ]"
        >
          <Callout label="Godot Stage (Experimental)">
            <p>Godot Stage (experimental) is running...</p>
          </Callout>
        </div>
      </div>

      <StageRenderError
        v-if="stageRenderError"
        :error="stageRenderError"
        :renderer="stageModelRenderer === 'live2d' ? 'Live2D' : stageModelRenderer ?? 'Model'"
        :model-id="stageModelSelected"
        @retry="retryStageRenderer"
      />
      <MuseWindowShare mode="badge" />
      <ZenoNotice :avoid-side="zenoNoticeAvoidSide" />
    </div>
  </div>
</template>
