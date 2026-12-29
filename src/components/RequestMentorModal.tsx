import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { useLidacta } from '../context/LidactaContext';
import {
  UserCheck,
  X,
  Send,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Info,
  Sparkles,
  ShieldCheck,
} from 'lucide-react';
import { WhatsAppVoiceRecorder } from './WhatsAppVoiceRecorder';
import { STAGE_META } from './LeaderView';
import { StageNumber } from '../types/lidacta';
import { safeString, extractErrorMessage } from '../utils/safeError';
import { QA_TEST_LEADER_ID } from '../utils/testSessionFixtures';
import { isQaMentorContext, QA_MENTOR_REQUEST_BLOCKED_MESSAGE } from '../utils/qaIsolation';

interface RequestMentorModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface ApiErrorState {
  status?: number;
  message: string;
}

export const RequestMentorModal: React.FC<RequestMentorModalProps> = ({ isOpen, onClose }) => {
  const { currentUser, sessionUser, isImpersonating, activeMentorship, requestHumanMentor } = useLidacta();

  const [reasonText, setReasonText] = useState('');
  const [priority, setPriority] = useState<'normal' | 'alta'>('normal');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [apiError, setApiError] = useState<ApiErrorState | null>(null);
  const [qaBlockedMessage, setQaBlockedMessage] = useState<string | null>(null);

  const [submittedData, setSubmittedData] = useState<{
    success: boolean;
    whatsappUrl: string;
    notificationId: string;
    realEmailSent: boolean;
    realEmailError?: string;
  } | null>(null);

  if (!isOpen) return null;

  const isQaSession =
    activeMentorship?.isTestSession === true ||
    currentUser.id === QA_TEST_LEADER_ID ||
    isQaMentorContext({ activeMentorship, currentUser });

  const currentStageNum = (activeMentorship?.currentStage || 1) as StageNumber;
  const currentStageMeta = STAGE_META[currentStageNum];

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isQaSession) {
      setApiError(null);
      setQaBlockedMessage(QA_MENTOR_REQUEST_BLOCKED_MESSAGE);
      return;
    }
    if (!reasonText.trim() || isSubmitting) return;

    if (
      !sessionUser ||
      sessionUser.role !== 'leader' ||
      isImpersonating ||
      currentUser.role !== 'leader'
    ) {
      setApiError({
        status: 403,
        message:
          'Solo líderes autenticados pueden solicitar asesoría 1:1 (no disponible en modo administrador o inspector).',
      });
      return;
    }

    setIsSubmitting(true);
    setApiError(null);
    setQaBlockedMessage(null);

    const fullReason =
      priority === 'alta'
        ? `[ALTA PRIORIDAD] ${reasonText.trim()}`
        : reasonText.trim();

    try {
      const result = await requestHumanMentor(fullReason, false);
      if (!result.success) {
        setApiError({
          message: result.message || 'El servidor rechazó la solicitud de mentoría.',
        });
        return;
      }

      setSubmittedData({
        success: true,
        whatsappUrl: result.whatsappUrl,
        notificationId: result.notificationId,
        realEmailSent: Boolean(result.realEmailSent),
        realEmailError: result.realEmailError,
      });
    } catch (err: any) {
      console.error('Error procesando solicitud de mentoría:', err);
      setApiError({
        message: err?.message || 'Error inesperado al procesar la solicitud',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVoiceTranscript = (text: string) => {
    setReasonText((prev) => (prev ? `${prev} ${text}` : text));
  };

  const handleVoiceSendDirect = async (text: string) => {
    if (isQaSession) {
      setApiError(null);
      setQaBlockedMessage(QA_MENTOR_REQUEST_BLOCKED_MESSAGE);
      return;
    }
    if (!text.trim() || isSubmitting) return;

    if (
      !sessionUser ||
      sessionUser.role !== 'leader' ||
      isImpersonating ||
      currentUser.role !== 'leader'
    ) {
      setApiError({
        status: 403,
        message:
          'Solo líderes autenticados pueden solicitar asesoría 1:1 (no disponible en modo administrador o inspector).',
      });
      return;
    }

    setIsSubmitting(true);
    setApiError(null);
    setQaBlockedMessage(null);

    const fullReason =
      priority === 'alta'
        ? `[ALTA PRIORIDAD] [Nota de Voz] ${text.trim()}`
        : `[Nota de Voz] ${text.trim()}`;

    try {
      const result = await requestHumanMentor(fullReason, true);
      if (!result.success) {
        setApiError({
          message: result.message || 'El servidor rechazó la solicitud de mentoría.',
        });
        return;
      }

      setSubmittedData({
        success: true,
        whatsappUrl: result.whatsappUrl,
        notificationId: result.notificationId,
        realEmailSent: Boolean(result.realEmailSent),
        realEmailError: result.realEmailError,
      });
    } catch (err: any) {
      console.error('Error procesando nota de voz para mentoría:', err);
      setApiError({
        message: err?.message || 'Error inesperado al procesar la nota de voz',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetAndClose = () => {
    setReasonText('');
    setPriority('normal');
    setSubmittedData(null);
    setApiError(null);
    setQaBlockedMessage(null);
    onClose();
  };

  const modalContent = (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-sm overflow-y-auto overflow-x-hidden">
      <div
        className="w-[92vw] sm:w-full sm:max-w-md mx-auto my-auto overflow-hidden rounded-2xl bg-white shadow-xl flex flex-col box-border max-w-full"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="relative p-3.5 sm:p-5 bg-[#2D1B4E] text-white w-full max-w-full box-border overflow-hidden">
          <div className="flex items-start gap-2.5 sm:gap-3 w-full pr-10 overflow-hidden">
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-[#F7B538] text-[#2D1B4E] flex items-center justify-center font-bold shadow-md shrink-0 mt-0.5">
              <UserCheck className="w-4 h-4 sm:w-5 sm:h-5 text-[#2D1B4E]" />
            </div>
            <div className="min-w-0 flex-1 overflow-hidden">
              <h2 className="font-heading font-extrabold text-sm sm:text-lg leading-tight break-words whitespace-normal text-white">
                Asesoría 1:1 Directa
              </h2>
              <p className="text-[11px] sm:text-xs text-[#FFF7EF]/80 mt-1 break-words whitespace-normal leading-normal">
                Acompañamiento personal directivo con Tania Padierna
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleResetAndClose}
            className="absolute top-3 right-3 sm:top-4 sm:right-4 w-8 h-8 rounded-lg flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            title="Cerrar ventana"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-3.5 sm:p-5 space-y-4 overflow-y-auto overflow-x-hidden max-h-[80vh] w-full max-w-full box-border break-words whitespace-normal">
          {/* QA ISOLATION BANNER: Shown when active session or user is QA */}
          {(isQaSession || qaBlockedMessage) && (
            <div
              data-testid="qa-mentor-request-blocked"
              className="p-3.5 sm:p-4 bg-amber-50 border border-amber-300 rounded-xl text-left space-y-1.5 w-full box-border"
            >
              <div className="flex items-start gap-2.5">
                <div className="w-7 h-7 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
                  <Info className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0 space-y-1">
                  <h4 className="font-heading font-bold text-xs sm:text-sm text-amber-900">
                    Modo Prueba QA · Envío bloqueado
                  </h4>
                  <p className="text-xs text-amber-800 leading-relaxed font-medium break-words">
                    {qaBlockedMessage || QA_MENTOR_REQUEST_BLOCKED_MESSAGE}{' '}
                    En sesiones de prueba no se envían correos reales ni se registran solicitudes en el servidor.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* VISIBLE ERROR BANNER: Shown if /api/mentor/request fails or rejects */}
          {apiError && !isQaSession && (
            <div className="p-3.5 sm:p-4 bg-red-50 border border-red-300 rounded-xl text-left space-y-2 w-full box-border">
              <div className="flex items-start gap-2.5 sm:gap-3">
                <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0 mt-0.5">
                  <AlertTriangle className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <h4 className="font-heading font-bold text-xs sm:text-sm text-red-800">
                      No se pudo registrar la solicitud de asesoría
                    </h4>
                    {apiError.status && (
                      <span className="text-[10px] font-mono bg-red-200 text-red-800 px-1.5 py-0.5 rounded-full font-bold">
                        Código {apiError.status}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-red-700 leading-relaxed font-medium break-words">
                    {safeString(apiError.message)}
                  </p>
                </div>
              </div>
            </div>
          )}

          {submittedData?.success ? (
            /* Success confirmation screen */
            <div className="text-center py-6 sm:py-8 space-y-5 w-full box-border">
              <div className="w-14 h-14 sm:w-16 sm:h-16 bg-[#E2F7E1] text-[#246B2A] rounded-2xl mx-auto flex items-center justify-center shadow-sm shrink-0">
                <CheckCircle2 className="w-8 h-8 sm:w-9 sm:h-9" />
              </div>

              <div className="space-y-2 max-w-md mx-auto px-1 sm:px-2 w-full">
                <h3 className="font-heading font-extrabold text-lg sm:text-2xl text-[#2D1B4E] leading-tight">
                  ¡Solicitud Registrada con Éxito!
                </h3>
                <p className="text-xs sm:text-sm text-[#4A3F55] leading-relaxed">
                  Tu solicitud quedó registrada en el Panel de Mentoría para Tania Padierna (Directora de Mentoría), quien te contactará a la brevedad.
                </p>
              </div>

              {submittedData.realEmailSent ? (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-medium text-left flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>También se envió la notificación automática por correo electrónico.</span>
                </div>
              ) : (
                <div
                  data-testid="mentor-email-warning"
                  className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-900 text-left flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold">Aviso sobre el envío de correo</p>
                    <p className="text-amber-800 leading-relaxed">
                      Tu solicitud ya quedó registrada en el sistema, pero no se pudo completar el envío automático por correo
                      {submittedData.realEmailError ? `: ${safeString(submittedData.realEmailError)}` : '.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="pt-2 max-w-xs mx-auto w-full">
                <button
                  type="button"
                  onClick={handleResetAndClose}
                  className="w-full min-h-[44px] px-6 py-2.5 bg-[#2D1B4E] hover:bg-[#493447] text-white text-xs sm:text-sm font-bold rounded-xl transition-all cursor-pointer active:scale-95 shadow-sm"
                >
                  Volver a mi acompañamiento
                </button>
              </div>
            </div>
          ) : (
            /* Request Form */
            <form onSubmit={(e) => handleSubmit(e)} className="space-y-4 w-full max-w-full box-border overflow-x-hidden">
              {/* Context banner showing leader and current case info */}
              <div className="p-3 sm:p-4 bg-[#FFF7EF] border border-[#FFD3BF] rounded-2xl space-y-1.5 w-full max-w-full box-border overflow-hidden">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs text-[#2D1B4E] font-bold">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <UserCheck className="w-4 h-4 text-[#BF3A1B] shrink-0" />
                    <span className="break-words whitespace-normal">Solicitante: {currentUser.name}</span>
                  </div>
                  <span className="text-[10px] sm:text-[11px] text-[#BF3A1B] bg-[#FFD3BF]/60 px-2 py-0.5 rounded-full font-bold self-start sm:self-auto shrink-0">
                    {currentStageMeta ? `${currentStageMeta.name}: ${currentStageMeta.shortTitle}` : `Etapa ${currentStageNum}`}
                  </span>
                </div>
                <div className="text-xs text-[#4A3F55] leading-snug break-words whitespace-normal">
                  <span className="font-semibold text-[#2D1B4E]">Caso activo: </span>
                  {activeMentorship?.title || 'Acompañamiento en curso'}
                </div>
              </div>

              {/* Priority Selector: 1 column on mobile, 2 columns on sm+ */}
              <div className="space-y-1.5 w-full max-w-full box-border">
                <label className="text-xs font-heading font-bold text-[#2D1B4E] block break-words whitespace-normal">
                  Nivel de urgencia:
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs w-full max-w-full box-border">
                  <button
                    type="button"
                    onClick={() => setPriority('normal')}
                    className={`w-full min-h-[42px] px-3 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 text-center box-border break-words whitespace-normal ${
                      priority === 'normal'
                        ? 'bg-[#2D1B4E] text-white border-[#2D1B4E] shadow-xs'
                        : 'bg-[#FFF7EF]/60 text-[#4A3F55] border-[#493447]/15 hover:border-[#BF3A1B]'
                    }`}
                  >
                    <span>📅 Normal (Dudas o alineación)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPriority('alta')}
                    className={`w-full min-h-[42px] px-3 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 text-center box-border break-words whitespace-normal ${
                      priority === 'alta'
                        ? 'bg-[#BF3A1B] text-white border-[#BF3A1B] shadow-xs ring-2 ring-[#BF3A1B]/30'
                        : 'bg-[#FFF7EF]/60 text-[#4A3F55] border-[#493447]/15 hover:border-[#BF3A1B]'
                    }`}
                  >
                    <span>⚡ Alta (Bloqueo o urgencia)</span>
                  </button>
                </div>
              </div>

              {/* Textarea for request reason */}
              <div className="space-y-1.5 w-full max-w-full box-border">
                <label className="text-xs font-heading font-bold text-[#2D1B4E] flex flex-wrap items-center justify-between gap-1 break-words whitespace-normal">
                  <span>¿En qué situación necesitas apoyo? *</span>
                  <span className="text-[10px] sm:text-[11px] font-normal text-[#4A3F55]/70">Escribe o dicta por voz</span>
                </label>
                <textarea
                  value={reasonText}
                  onChange={(e) => {
                    setReasonText(e.target.value);
                    if (apiError) setApiError(null);
                  }}
                  placeholder="Explica brevemente la duda, bloqueo o situación en la que requieres apoyo directo de un mentor..."
                  rows={4}
                  required
                  disabled={isSubmitting}
                  className="w-full box-border max-w-full p-3 sm:p-4 text-xs sm:text-sm text-[#2D1B4E] bg-[#FFF7EF]/50 border border-[#493447]/20 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#BF3A1B] focus:border-transparent transition-all placeholder:text-[#4A3F55]/50 leading-relaxed resize-y break-words whitespace-normal"
                />
              </div>

              {/* Voice Recording Control (WhatsApp Style) */}
              <div className="p-3 bg-[#FFF7EF]/60 border border-[#493447]/15 rounded-2xl space-y-2 w-full">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#2D1B4E] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#F7B538] shrink-0" />
                    <span>Opción: Explicar por nota de voz</span>
                  </span>
                </div>

                <WhatsAppVoiceRecorder
                  stageNumber={currentStageNum}
                  stageName="Solicitud de Mentoría"
                  mode="stage-card"
                  disabled={isSubmitting || isQaSession}
                  isSending={isSubmitting}
                  onTranscript={handleVoiceTranscript}
                  onSendDirect={(transcript) => handleVoiceSendDirect(transcript)}
                />
              </div>

              {/* Confidentiality Notice */}
              <div className="p-2.5 sm:p-3 bg-neutral-50 rounded-xl border border-[#493447]/10 flex items-center gap-2 text-xs text-[#4A3F55] max-w-full overflow-hidden box-border">
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <p className="leading-snug text-[11px] sm:text-xs">
                  Tu solicitud será enviada de forma confidencial a la Directora de Mentoría.
                </p>
              </div>

              {/* Actions Footer */}
              <div className="flex flex-col-reverse sm:flex-row items-center justify-end gap-2 pt-2 border-t border-[#493447]/10 w-full max-w-full box-border">
                <button
                  type="button"
                  onClick={handleResetAndClose}
                  className="w-full sm:w-auto min-h-[44px] px-4 py-2 border border-[#493447]/20 text-[#4A3F55] hover:bg-neutral-100 text-xs font-semibold rounded-xl transition-colors cursor-pointer"
                >
                  Cancelar
                </button>

                <button
                  type="submit"
                  disabled={!reasonText.trim() || isSubmitting || isQaSession}
                  className="w-full sm:w-auto min-h-[44px] px-5 sm:px-6 py-2.5 bg-[#F7B538] hover:bg-[#f5a623] text-[#2D1B4E] font-heading font-extrabold text-xs sm:text-sm rounded-xl shadow-md transition-all cursor-pointer flex items-center justify-center gap-2 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmitting ? (
                    <span className="flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      Enviando solicitud...
                    </span>
                  ) : (
                    <>
                      <span>Solicitar Asesoría 1:1</span>
                      <Send className="w-4 h-4 text-[#2D1B4E]" />
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};
