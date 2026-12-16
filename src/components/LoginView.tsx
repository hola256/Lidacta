import React, { useEffect, useState } from 'react';
import { useLidacta } from '../context/LidactaContext';
import { authService } from '../services/authService';
import { v2AdminService } from '../services/v2AdminService';
import { safeString, extractErrorMessage } from '../utils/safeError';
import {
  Lock,
  Mail,
  KeyRound,
  Eye,
  EyeOff,
  ShieldCheck,
  Sparkles,
  ArrowRight,
  ArrowDown,
  AlertCircle,
  CheckCircle2,
  UserCheck,
  Compass,
  Users,
  Lightbulb,
  MessageSquare,
  Target,
  Bot,
  Ticket,
  User,
} from 'lucide-react';

const TYPICAL_CHALLENGES = [
  {
    title: 'Retroalimentación constructiva',
    icon: MessageSquare,
  },
  {
    title: 'Manejo de conflictos',
    icon: Users,
  },
  {
    title: 'Delegación y seguimiento',
    icon: Target,
  },
  {
    title: 'Comunicación con el equipo',
    icon: Lightbulb,
  },
  {
    title: 'Motivación y alineación',
    icon: Compass,
  },
];

const STAGES_OVERVIEW = [
  {
    num: 1,
    title: 'Detectar qué sucede',
    desc: 'Comprender el desafío que enfrenta el líder.',
  },
  {
    num: 2,
    title: 'Analizar perspectivas y habilidades',
    desc: 'Analizar perspectivas y habilidades de liderazgo involucradas.',
  },
  {
    num: 3,
    title: 'Diseñar alternativas',
    desc: 'Explorar alternativas de solución.',
  },
  {
    num: 4,
    title: 'Practicar antes de actuar',
    desc: 'Practicar antes de actuar, cuando sea pertinente.',
  },
  {
    num: 5,
    title: 'Actuar',
    desc: 'Construir su propio plan de acción.',
  },
  {
    num: 6,
    title: 'Aprender y reflexionar',
    desc: 'Reflexionar sobre su experiencia y aprendizajes.',
  },
  {
    num: 7,
    title: 'Cierre y retroalimentación',
    desc: 'Recibir un reporte final que integra su proceso.',
  },
];

const KEY_DIFFERENTIATORS = [
  {
    title: 'Acompañamiento personalizado',
    desc: 'Cada proceso parte del contexto, las circunstancias y los involucrados en la situación específica que vive el líder.',
    icon: UserCheck,
  },
  {
    title: 'Inteligencia artificial aplicada al desarrollo',
    desc: 'Utiliza modelos de lenguaje guiados por una metodología pedagógica para cuestionar, orientar y facilitar la reflexión, sin sustituir el criterio ni las decisiones del líder.',
    icon: Bot,
  },
  {
    title: 'Aprendizaje orientado a la acción',
    desc: 'No se queda en conceptos teóricos; ayuda al líder a definir compromisos concretos, ensayar conversaciones cuando es necesario y reflexionar sobre los resultados obtenidos.',
    icon: Target,
  },
];

type AuthViewMode = 'login' | 'request_reset' | 'confirm_reset' | 'accept_invite';

export function resolveInitialAuthParams(search?: string): {
  viewMode: AuthViewMode;
  inviteToken: string;
  resetToken: string;
} {
  try {
    const rawSearch =
      search !== undefined
        ? search
        : typeof window !== 'undefined'
          ? window.location.search
          : '';
    const params = new URLSearchParams(rawSearch);
    const urlInvite = params.get('inviteToken')?.trim() || '';
    if (urlInvite) {
      return {
        viewMode: 'accept_invite',
        inviteToken: urlInvite,
        resetToken: '',
      };
    }
    const urlReset = params.get('resetToken')?.trim() || '';
    if (urlReset) {
      return {
        viewMode: 'confirm_reset',
        inviteToken: '',
        resetToken: urlReset,
      };
    }
  } catch {}

  return {
    viewMode: 'login',
    inviteToken: '',
    resetToken: '',
  };
}

export const LoginView: React.FC = () => {
  const { login } = useLidacta();

  const [initialAuthParams] = useState(() => resolveInitialAuthParams());
  const [viewMode, setViewMode] = useState<AuthViewMode>(initialAuthParams.viewMode);

  // Form fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Password reset fields
  const [resetEmail, setResetEmail] = useState('');
  const [resetToken, setResetToken] = useState(initialAuthParams.resetToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  // Invitation accept fields
  const [inviteToken, setInviteToken] = useState(initialAuthParams.inviteToken);
  const [inviteName, setInviteName] = useState('');
  const [invitePassword, setInvitePassword] = useState('');
  const [showInvitePassword, setShowInvitePassword] = useState(false);

  // Status & feedback
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const isInvitationView = viewMode === 'accept_invite';

  useEffect(() => {
    if (initialAuthParams.viewMode === 'confirm_reset') {
      const timer = setTimeout(() => {
        document.getElementById('portal-acceso')?.scrollIntoView({ behavior: 'smooth' });
      }, 120);
      return () => clearTimeout(timer);
    }
  }, [initialAuthParams.viewMode]);

  const clearAuthUrlParams = () => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('inviteToken');
      url.searchParams.delete('resetToken');
      window.history.replaceState({}, '', url.pathname + (url.search || '') + url.hash);
    } catch {}
  };

  const switchMode = (nextMode: AuthViewMode) => {
    setErrorMessage(null);
    setSuccessMessage(null);
    setViewMode(nextMode);
  };

  const handleEmailChange = (val: string) => {
    setEmail(val);
  };

  // Centralized v2 Login handler
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setErrorMessage('Por favor, ingresa tu correo electrónico corporativo.');
      return;
    }

    if (!password.trim()) {
      setErrorMessage('Por favor, ingresa tu contraseña de acceso.');
      return;
    }

    setIsLoading(true);

    try {
      const res = await login(cleanEmail, password.trim());
      if (!res.success) {
        setErrorMessage(
          extractErrorMessage(
            res.message,
            'No se pudo iniciar sesión. Verifica tus credenciales.'
          )
        );
      }
    } catch (err: any) {
      setErrorMessage(extractErrorMessage(err, 'Error inesperado al iniciar sesión.'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleRequestResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const cleanResetEmail = resetEmail.trim().toLowerCase();
    if (!cleanResetEmail || !cleanResetEmail.includes('@')) {
      setErrorMessage('Por favor, ingresa un correo electrónico válido.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await authService.requestPasswordReset(cleanResetEmail);
      if (!res.success) {
        setErrorMessage(res.message);
      } else {
        setSuccessMessage(res.message);
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!resetToken.trim()) {
      setErrorMessage('Ingresa el código o token de recuperación.');
      return;
    }
    if (newPassword.trim().length < 8) {
      setErrorMessage('La nueva contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMessage('Las contraseñas ingresadas no coinciden.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await authService.confirmPasswordReset(resetToken.trim(), newPassword);
      if (!res.success) {
        setErrorMessage(res.message);
      } else {
        clearAuthUrlParams();
        setResetToken('');
        setNewPassword('');
        setConfirmNewPassword('');
        setViewMode('login');
        setSuccessMessage(res.message);
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleAcceptInvitationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!inviteToken.trim()) {
      setErrorMessage('Ingresa el código o token de tu invitación.');
      return;
    }
    if (!inviteName.trim()) {
      setErrorMessage('Por favor, ingresa tu nombre completo.');
      return;
    }
    if (invitePassword.trim().length < 8) {
      setErrorMessage('Tu contraseña debe tener al menos 8 caracteres.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await v2AdminService.acceptInvitation({
        token: inviteToken.trim(),
        name: inviteName.trim(),
        password: invitePassword,
      });

      if (!res.success || !res.data?.user) {
        setErrorMessage(res.message || 'No se pudo activar tu cuenta con esta invitación.');
        return;
      }

      const activatedEmail = res.data.user.email;
      clearAuthUrlParams();
      setEmail(activatedEmail);
      setInviteToken('');

      const loginRes = await login(activatedEmail, invitePassword);
      if (!loginRes.success) {
        setInvitePassword('');
        setViewMode('login');
        setSuccessMessage(
          `Cuenta activada para ${activatedEmail}. Ya puedes iniciar sesión con tu contraseña.`
        );
      }
    } finally {
      setIsLoading(false);
    }
  };

  const scrollToAccess = (e?: React.MouseEvent) => {
    if (e) e.preventDefault();
    const el = document.getElementById('portal-acceso');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#2D1B4E] flex flex-col justify-between p-4 sm:p-6 lg:p-8 font-sans text-white relative overflow-x-hidden selection:bg-[#FFD3BF] selection:text-[#2D1B4E]">
      {/* Decorative ambient subtle glow */}
      <div className="absolute -top-32 -left-32 w-96 h-96 rounded-full bg-[#493447]/40 blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -right-32 w-96 h-96 rounded-full bg-[#BF3A1B]/15 blur-3xl pointer-events-none" />

      {/* Top Brand Bar */}
      <header className="w-full max-w-screen-xl mx-auto min-h-20 md:min-h-24 flex items-center justify-between gap-3 py-2.5 sm:py-3 shrink-0 relative z-10">
        <div className="flex items-center shrink-0">
          <img
            src="/logo.svg"
            alt="Lidacta - Desarrollo de Liderazgo en Acción"
            className="h-12 sm:h-14 md:h-16 lg:h-20 w-auto object-contain select-none transition-all"
          />
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          {!isInvitationView && (
            <button
              type="button"
              onClick={scrollToAccess}
              className="inline-flex items-center gap-1.5 px-3.5 sm:px-4 py-2 bg-[#F7B538] hover:bg-[#e5a62f] text-[#2D1B4E] font-heading font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-[#F7B538]/15 transition-all cursor-pointer active:scale-98"
            >
              <span>Acceder a Lidacta</span>
              <ArrowDown className="w-3.5 h-3.5 shrink-0" />
            </button>
          )}

          <div className="flex items-center gap-2 px-3 py-1.5 bg-white/10 border border-white/15 rounded-full text-xs text-[#FFF7EF] shrink-0">
            <ShieldCheck className="w-4 h-4 text-[#F7B538] shrink-0" />
            <span className="hidden sm:inline">Acceso Seguro y Confidencial</span>
            <span className="sm:hidden font-medium">Seguro</span>
          </div>
        </div>
      </header>

      {/* Public Presentation + Access Portal Container */}
      <main className={`w-full max-w-screen-xl mx-auto flex-1 flex flex-col relative z-10 ${isInvitationView ? 'justify-center' : ''}`}>
        {!isInvitationView && (
          <>
        {/* Sección 1: Presentación principal (Hero) */}
        <section className="pt-8 pb-12 sm:pt-12 sm:pb-16 lg:pt-16 lg:pb-20 border-b border-white/10">
          <div className="max-w-4xl mx-auto text-center space-y-6">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#FFF7EF] border border-[#BF3A1B]/30 text-[#2D1B4E] text-xs sm:text-sm font-semibold tracking-wide shadow-sm">
              <Sparkles className="w-4 h-4 text-[#BF3A1B] shrink-0" />
              <span>Lidacta · Desarrollo de Liderazgo en Acción</span>
            </div>

            <h1 className="font-heading font-extrabold text-3xl sm:text-4xl lg:text-5xl text-white tracking-tight leading-tight">
              Capacitar a los lideres es importante. <span className="text-[#F7B538]">Acompañarlos</span> cuando necesitan ponerlo en <span className="text-[#F7B538]">práctica</span> es el verdadero <span className="text-[#F7B538]">reto</span>.
            </h1>

            <div className="max-w-3xl mx-auto space-y-4 text-sm sm:text-base lg:text-lg text-[#FFF7EF]/85 leading-relaxed">
              <p>
                Lidacta es una plataforma de mentoría para líderes, impulsada por inteligencia artificial, que acompaña a quienes coordinan personas a comprender y resolver situaciones cotidianas de liderazgo.
              </p>
              <p>
                A través de conversaciones guiadas y un proceso estructurado de siete etapas, transforma los desafíos reales del trabajo en oportunidades de aprendizaje y aplicación práctica.
              </p>
            </div>

            <div className="pt-2 flex justify-center">
              <button
                type="button"
                onClick={scrollToAccess}
                className="inline-flex items-center gap-2.5 px-7 py-3.5 bg-[#F7B538] hover:bg-[#e5a62f] text-[#2D1B4E] font-heading font-extrabold text-sm sm:text-base rounded-xl shadow-lg shadow-[#F7B538]/20 transition-all cursor-pointer active:scale-98"
              >
                <span>Acceder a Lidacta</span>
                <ArrowDown className="w-4 h-4 shrink-0" />
              </button>
            </div>
          </div>
        </section>

        {/* Sección 2: El problema que atendemos */}
        <section className="py-12 sm:py-16 border-b border-white/10">
          <div className="max-w-4xl mx-auto space-y-8">
            <div className="text-center space-y-4">
              <span className="text-xs font-heading font-bold uppercase tracking-widest text-[#F7B538]">
                El desafío cotidiano
              </span>
              <h2 className="font-heading font-extrabold text-2xl sm:text-3xl text-white tracking-tight">
                Liderar personas también implica enfrentar desafíos cotidianos.
              </h2>
              <p className="text-sm sm:text-base text-[#FFF7EF]/80 leading-relaxed max-w-3xl mx-auto">
                Quienes coordinan equipos toman decisiones constantes sobre retroalimentación, manejo de conflictos, comunicación, delegación y motivación. Sin embargo, el aprendizaje tradicional suele llegar lejos del momento en que ocurre la situación. Lidacta acerca el acompañamiento justo cuando el líder necesita analizar un reto real y decidir cómo actuar.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
              {TYPICAL_CHALLENGES.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.title}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#FFD3BF] border border-[#BF3A1B]/25 text-xs sm:text-sm font-semibold text-[#2D1B4E] shadow-sm"
                  >
                    <Icon className="w-4 h-4 text-[#BF3A1B] shrink-0" />
                    <span>{item.title}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Sección 3: ¿Cómo funciona Lidacta? */}
        <section className="py-12 sm:py-16 border-b border-white/10">
          <div className="max-w-5xl mx-auto space-y-10">
            <div className="text-center space-y-3">
              <span className="text-xs font-heading font-bold uppercase tracking-widest text-[#F7B538]">
                ¿Cómo funciona Lidacta?
              </span>
              <h2 className="font-heading font-extrabold text-2xl sm:text-3xl text-white tracking-tight">
                Un proceso de acompañamiento en siete etapas.
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {STAGES_OVERVIEW.map((stage, idx) => (
                <div
                  key={stage.num}
                  className={`p-5 rounded-2xl border shadow-md flex items-start gap-4 ${
                    idx % 2 === 0
                      ? 'bg-[#FFF7EF] border-[#EADBCB]'
                      : 'bg-[#EADBCB] border-[#BF3A1B]/20'
                  } ${
                    stage.num === 7 ? 'sm:col-span-2 lg:col-span-3 lg:max-w-md lg:mx-auto lg:w-full' : ''
                  }`}
                >
                  <div className="w-9 h-9 rounded-xl bg-[#FFFFFF] border border-[#BF3A1B]/35 text-[#BF3A1B] font-heading font-extrabold text-sm flex items-center justify-center shrink-0 shadow-xs">
                    {stage.num}
                  </div>
                  <div className="space-y-1">
                    <h3 className="font-heading font-bold text-sm sm:text-base text-[#2D1B4E]">
                      {stage.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-[#2D1B4E]/80 leading-relaxed">
                      {stage.desc}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Sección 4: ¿Qué hace diferente a Lidacta? */}
        <section className="py-12 sm:py-16 border-b border-white/10">
          <div className="max-w-5xl mx-auto space-y-10">
            <div className="text-center space-y-3">
              <span className="text-xs font-heading font-bold uppercase tracking-widest text-[#F7B538]">
                ¿Qué hace diferente a Lidacta?
              </span>
              <h2 className="font-heading font-extrabold text-2xl sm:text-3xl text-white tracking-tight">
                Aprender liderazgo a partir de situaciones reales.
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {KEY_DIFFERENTIATORS.map((diff, idx) => {
                const Icon = diff.icon;
                return (
                  <div
                    key={diff.title}
                    className={`p-6 rounded-2xl border shadow-md space-y-3 ${
                      idx % 2 === 0
                        ? 'bg-[#FFF7EF] border-[#EADBCB]'
                        : 'bg-[#EADBCB] border-[#BF3A1B]/20'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-xl bg-[#FFFFFF] border border-[#BF3A1B]/35 text-[#BF3A1B] flex items-center justify-center shadow-xs">
                      <Icon className="w-5 h-5" />
                    </div>
                    <h3 className="font-heading font-bold text-base sm:text-lg text-[#2D1B4E]">
                      {diff.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-[#2D1B4E]/80 leading-relaxed">
                      {diff.desc}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
          </>
        )}

        {/* Sección 5: Acceso a Lidacta (Portal de Acceso exclusivo por invitación) */}
        <section
          id="portal-acceso"
          className={`w-full max-w-lg mx-auto scroll-mt-6 flex flex-col justify-center animate-in fade-in zoom-in-95 duration-300 ${
            isInvitationView ? 'py-6 sm:py-10' : 'py-12 sm:py-16'
          }`}
        >
          {!isInvitationView && (
            <div className="text-center space-y-1.5 mb-6">
              <span className="text-xs font-heading font-bold uppercase tracking-widest text-[#F7B538]">
                Portal de Acceso
              </span>
              <h2 className="font-heading font-extrabold text-2xl text-white tracking-tight">
                Accede a tu cuenta
              </h2>
            </div>
          )}

          <div className="bg-[#24153F]/95 backdrop-blur-xl border border-white/15 rounded-3xl p-6 sm:p-8 shadow-2xl space-y-5">
            {/* Card Header */}
            <div className="text-center space-y-1.5">
              <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-[#F7B538]/15 border border-[#F7B538]/30 text-[#F7B538] mb-1">
                <Lock className="w-6 h-6" />
              </div>
              <h1 className="font-heading font-extrabold text-2xl sm:text-3xl text-white tracking-tight">
                {viewMode === 'login' && 'Portal de Acceso'}
                {viewMode === 'request_reset' && 'Recuperar Contraseña'}
                {viewMode === 'confirm_reset' && 'Nueva Contraseña'}
                {viewMode === 'accept_invite' && 'Activar Invitación'}
              </h1>
              <p className="text-xs sm:text-sm text-[#FFF7EF]/80 leading-relaxed max-w-sm mx-auto">
                {viewMode === 'login' && 'Ingresa tus credenciales para acceder a Lidacta'}
                {viewMode === 'request_reset' && 'Solicita un enlace de recuperación para tu cuenta activa'}
                {viewMode === 'confirm_reset' && 'Ingresa tu token de recuperación y define una nueva contraseña'}
                {viewMode === 'accept_invite' && 'Activa tu acceso con el token de invitación de tu organización'}
              </p>
            </div>

            {successMessage && (
              <div className="p-3.5 bg-emerald-950/90 border-2 border-emerald-500 text-emerald-100 rounded-xl text-xs sm:text-sm flex items-start gap-3 shadow-lg animate-in fade-in" role="status">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div className="flex-1 space-y-0.5">
                  <span className="font-bold text-emerald-200 block text-xs uppercase tracking-wider">Confirmación</span>
                  <span className="leading-relaxed block text-emerald-100 font-medium">{safeString(successMessage)}</span>
                </div>
              </div>
            )}

            {/* Error / Alert notification banner - Alerta visible protegida contra error #31 de React */}
            {errorMessage && (
              <div className="p-3.5 bg-rose-950/90 border-2 border-rose-500 text-rose-100 rounded-xl text-xs sm:text-sm flex items-start gap-3 shadow-lg animate-in fade-in" role="alert">
                <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div className="flex-1 space-y-0.5">
                  <span className="font-bold text-rose-200 block text-xs uppercase tracking-wider">Aviso en la Solicitud</span>
                  <span className="leading-relaxed block text-rose-100 font-medium">{safeString(errorMessage)}</span>
                </div>
              </div>
            )}

            {/* FORM 1: INICIAR SESIÓN */}
            {viewMode === 'login' && (
              <form onSubmit={handleLoginSubmit} className="space-y-4 animate-in fade-in">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                    Correo Electrónico *
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 absolute left-3.5 top-3.5 text-[#FFF7EF]/50 pointer-events-none" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => handleEmailChange(e.target.value)}
                      placeholder="tu.correo@empresa.com"
                      className="w-full pl-10 pr-4 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B] focus:ring-2 focus:ring-[#BF3A1B]/50 transition-all"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                      Contraseña *
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setResetEmail(email);
                        switchMode('request_reset');
                      }}
                      className="text-[11px] font-semibold text-[#F7B538] hover:underline cursor-pointer"
                    >
                      ¿Olvidaste tu contraseña?
                    </button>
                  </div>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 absolute left-3.5 top-3.5 text-[#FFF7EF]/50 pointer-events-none" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                      className="w-full pl-10 pr-10 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B] focus:ring-2 focus:ring-[#BF3A1B]/50 transition-all"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-3 text-white/50 hover:text-white cursor-pointer p-0.5"
                      title={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full min-h-[48px] py-3.5 px-6 bg-[#F7B538] hover:bg-[#e5a62f] text-[#2D1B4E] font-heading font-extrabold text-sm rounded-xl shadow-lg shadow-[#F7B538]/20 transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-98 disabled:opacity-50 mt-2"
                >
                  {isLoading ? (
                    <span>Validando credenciales...</span>
                  ) : (
                    <>
                      <span>Acceder a Lidacta</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>

                <div className="pt-2 flex flex-col items-center gap-2 text-center">
                  <p className="text-xs text-[#FFF7EF]/65">
                    El acceso a Lidacta funciona exclusivamente por invitación de tu organización.
                  </p>
                  <button
                    type="button"
                    onClick={() => switchMode('accept_invite')}
                    className="text-xs font-bold text-[#F7B538] hover:underline cursor-pointer"
                  >
                    ¿Recibiste una invitación? Activar cuenta aquí
                  </button>
                </div>
              </form>
            )}

            {/* FORM 2: SOLICITAR RECUPERACIÓN */}
            {viewMode === 'request_reset' && (
              <form onSubmit={handleRequestResetSubmit} className="space-y-4 animate-in fade-in">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                    Correo Electrónico de tu Cuenta *
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 absolute left-3.5 top-3.5 text-[#FFF7EF]/50 pointer-events-none" />
                    <input
                      type="email"
                      required
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="tu.correo@empresa.com"
                      className="w-full pl-10 pr-4 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B] focus:ring-2 focus:ring-[#BF3A1B]/50 transition-all"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full min-h-[48px] py-3.5 px-6 bg-[#F7B538] hover:bg-[#e5a62f] text-[#2D1B4E] font-heading font-extrabold text-sm rounded-xl shadow-lg shadow-[#F7B538]/20 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isLoading ? 'Procesando solicitud...' : 'Enviar solicitud de recuperación'}
                </button>

                <div className="flex items-center justify-between text-xs pt-1">
                  <button
                    type="button"
                    onClick={() => switchMode('confirm_reset')}
                    className="text-[#F7B538] hover:underline font-semibold cursor-pointer"
                  >
                    Ya tengo un código/token
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="text-[#FFF7EF]/75 hover:text-white cursor-pointer"
                  >
                    Volver a iniciar sesión
                  </button>
                </div>
              </form>
            )}

            {/* FORM 3: CONFIRMAR NUEVA CONTRASEÑA */}
            {viewMode === 'confirm_reset' && (
              <form onSubmit={handleConfirmResetSubmit} className="space-y-4 animate-in fade-in">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                    Token de Recuperación *
                  </label>
                  <div className="relative">
                    <Ticket className="w-4 h-4 absolute left-3.5 top-3.5 text-[#FFF7EF]/50 pointer-events-none" />
                    <input
                      type="text"
                      required
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      placeholder="Pega tu token de recuperación"
                      className="w-full pl-10 pr-4 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                    Nueva Contraseña (mín. 8 caracteres) *
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full px-4 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                    Confirmar Nueva Contraseña *
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className="w-full px-4 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full min-h-[48px] py-3.5 px-6 bg-[#F7B538] hover:bg-[#e5a62f] text-[#2D1B4E] font-heading font-extrabold text-sm rounded-xl shadow-lg shadow-[#F7B538]/20 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isLoading ? 'Actualizando contraseña...' : 'Guardar Nueva Contraseña'}
                </button>

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="text-xs text-[#FFF7EF]/75 hover:text-white cursor-pointer"
                  >
                    Volver a iniciar sesión
                  </button>
                </div>
              </form>
            )}

            {/* FORM 4: ACEPTAR INVITACIÓN DE UN SOLO USO */}
            {viewMode === 'accept_invite' && (
              <form onSubmit={handleAcceptInvitationSubmit} className="space-y-4 animate-in fade-in">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                    Código / Token de Invitación *
                  </label>
                  <div className="relative">
                    <Ticket className="w-4 h-4 absolute left-3.5 top-3.5 text-[#FFF7EF]/50 pointer-events-none" />
                    <input
                      type="text"
                      required
                      value={inviteToken}
                      onChange={(e) => setInviteToken(e.target.value)}
                      placeholder="Pega el código enviado por tu organización"
                      className="w-full pl-10 pr-4 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                    Nombre Completo *
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 absolute left-3.5 top-3.5 text-[#FFF7EF]/50 pointer-events-none" />
                    <input
                      type="text"
                      required
                      value={inviteName}
                      onChange={(e) => setInviteName(e.target.value)}
                      placeholder="Tu nombre y apellido"
                      className="w-full pl-10 pr-4 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#FFF7EF]/90">
                    Define tu Contraseña (mín. 8 caracteres) *
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 absolute left-3.5 top-3.5 text-[#FFF7EF]/50 pointer-events-none" />
                    <input
                      type={showInvitePassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={invitePassword}
                      onChange={(e) => setInvitePassword(e.target.value)}
                      placeholder="••••••••••••"
                      className="w-full pl-10 pr-10 py-3 bg-white/10 border border-white/20 rounded-xl text-xs sm:text-sm text-white placeholder-white/35 focus:outline-none focus:border-[#BF3A1B]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowInvitePassword(!showInvitePassword)}
                      className="absolute right-3 top-3 text-white/50 hover:text-white cursor-pointer p-0.5"
                    >
                      {showInvitePassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full min-h-[48px] py-3.5 px-6 bg-[#F7B538] hover:bg-[#e5a62f] text-[#2D1B4E] font-heading font-extrabold text-sm rounded-xl shadow-lg shadow-[#F7B538]/20 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isLoading ? 'Activando tu acceso...' : 'Activar Cuenta e Ingresar'}
                </button>

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="text-xs text-[#FFF7EF]/75 hover:text-white cursor-pointer"
                  >
                    Ya tengo cuenta · Iniciar sesión
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>
      </main>

      {/* Footer Info */}
      <footer className="w-full max-w-screen-xl mx-auto py-4 text-center text-xs text-[#FFF7EF]/60 flex flex-col lg:flex-row items-center justify-between gap-3 border-t border-white/10 shrink-0 relative z-10">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#F7B538] shrink-0" />
          <span>Protocolo Estricto de Confidencialidad y Encriptación</span>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[#FFF7EF]/75">
          <a
            href="mailto:hola@lidacta.com"
            className="inline-flex items-center gap-1.5 hover:text-[#F7B538] transition-colors"
          >
            <Mail className="w-3.5 h-3.5 text-[#F7B538]/80 shrink-0" />
            <span>hola@lidacta.com</span>
          </a>
          <span className="text-white/25 hidden sm:inline" aria-hidden="true">·</span>
          <a
            href="https://drive.google.com/file/d/1xVUuMbx1myOMCz4_jOa9_HjR8Ua9fJqv/view"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-[#F7B538] underline decoration-white/25 underline-offset-4 transition-colors"
          >
            Aviso de Privacidad
          </a>
        </div>

        <div>
          <span>Lidacta © 2026 · Plataforma de Liderazgo y Acción</span>
        </div>
      </footer>
    </div>
  );
};
