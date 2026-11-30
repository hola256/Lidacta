import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  LIDACTA_AVATAR_ICON_PATH,
  resolveLeaderMessageLabel,
  STAGE6_RETURN_GUIDANCE_EXACT_TEXT,
} from '../src/components/LeaderView';

describe('Identidad visual de conversación en LeaderView', () => {
  const leaderViewPath = path.resolve(process.cwd(), 'src/components/LeaderView.tsx');
  const leaderViewSource = fs.readFileSync(leaderViewPath, 'utf8');

  it('1. El recurso SVG oficial existe en public/assets/aistudio/ y coincide con la ruta configurada', () => {
    assert.equal(LIDACTA_AVATAR_ICON_PATH, '/assets/aistudio/icono_fondo_ciruela_0bbc2d6b.svg');
    const assetDiskPath = path.resolve(process.cwd(), 'public', LIDACTA_AVATAR_ICON_PATH.replace(/^\//, ''));
    assert.ok(fs.existsSync(assetDiskPath), 'El archivo SVG oficial debe existir en public/assets/aistudio/');
    const svgContent = fs.readFileSync(assetDiskPath, 'utf8');
    assert.ok(svgContent.includes('<svg'), 'El recurso debe ser un SVG válido');
    assert.ok(svgContent.includes('#2D1B4E'), 'El SVG debe conservar el fondo ciruela oficial');
  });

  it('2. Sustituye el avatar "L" en mensajes de Lidacta conservando w-8 h-8 rounded-xl y proporciones', () => {
    const startIdx = leaderViewSource.indexOf('const renderSingleMessage');
    const endIdx = leaderViewSource.indexOf('Lidacta · Mentora Sr.', startIdx);
    assert.ok(startIdx !== -1 && endIdx !== -1, 'Debe existir renderSingleMessage con el bloque de avatar de Lidacta');
    const messageAvatarBlock = leaderViewSource.slice(startIdx, endIdx);

    assert.ok(messageAvatarBlock.includes('w-8 h-8 rounded-xl bg-[#2D1B4E] overflow-hidden'));
    assert.ok(!messageAvatarBlock.includes('rounded-full'));
    assert.ok(messageAvatarBlock.includes('src={LIDACTA_AVATAR_ICON_PATH}'));
    assert.ok(messageAvatarBlock.includes('alt="Lidacta"'));
    assert.ok(messageAvatarBlock.includes('object-contain'));
    assert.ok(
      !/<div[^>]*w-8 h-8 rounded-xl[^>]*>\s*L\s*<\/div>/.test(leaderViewSource),
      'No debe quedar la letra "L" como avatar en los mensajes de Lidacta'
    );
  });

  it('3. Sustituye el avatar "L" en el indicador de espera "Lidacta está pensando su respuesta..."', () => {
    const thinkingLabelIdx = leaderViewSource.indexOf('Lidacta está pensando su respuesta...');
    assert.ok(thinkingLabelIdx !== -1, 'Debe existir el indicador de espera de Lidacta');
    const thinkingStartIdx = leaderViewSource.lastIndexOf('isCurrent && isSendingMessage', thinkingLabelIdx);
    assert.ok(thinkingStartIdx !== -1, 'Debe existir el bloque condicional isSendingMessage');
    const thinkingBlock = leaderViewSource.slice(thinkingStartIdx, thinkingLabelIdx);

    assert.ok(thinkingBlock.includes('w-7 h-7 rounded-xl bg-[#2D1B4E] overflow-hidden'));
    assert.ok(!thinkingBlock.includes('rounded-full'));
    assert.ok(thinkingBlock.includes('src={LIDACTA_AVATAR_ICON_PATH}'));
    assert.ok(thinkingBlock.includes('alt="Lidacta"'));
    assert.ok(thinkingBlock.includes('object-contain'));
    assert.ok(
      !/<div[^>]*w-7 h-7 rounded-xl[^>]*>\s*L\s*<\/div>/.test(leaderViewSource),
      'No debe quedar la letra "L" como avatar en el indicador de espera'
    );
  });

  it('4. Resuelve dinámicamente el nombre del líder con prioridad currentUser.name -> activeMentorship.leaderName -> "Líder"', () => {
    assert.equal(resolveLeaderMessageLabel('Sofía Mendoza', 'Otro Nombre'), 'Sofía Mendoza');
    assert.equal(resolveLeaderMessageLabel('  Carlos Ramírez  ', 'Respaldo'), 'Carlos Ramírez');
    assert.equal(resolveLeaderMessageLabel('', 'Ana López'), 'Ana López');
    assert.equal(resolveLeaderMessageLabel('   ', '  Ana López  '), 'Ana López');
    assert.equal(resolveLeaderMessageLabel(undefined, 'Mariana Cruz'), 'Mariana Cruz');

    // Respaldo "Líder" cuando no existe nombre en ninguna fuente
    assert.equal(resolveLeaderMessageLabel(undefined, undefined), 'Líder');
    assert.equal(resolveLeaderMessageLabel(null, null), 'Líder');
    assert.equal(resolveLeaderMessageLabel('', ''), 'Líder');
    assert.equal(resolveLeaderMessageLabel('   ', '   '), 'Líder');

    // Verificación en LeaderView.tsx: reemplaza "Voz del líder" por leaderDisplayName
    assert.ok(!leaderViewSource.includes('Voz del líder'));
    assert.ok(
      leaderViewSource.includes(
        'const leaderDisplayName = resolveLeaderMessageLabel(\n      currentUser?.name,\n      activeMentorship?.leaderName\n    );'
      )
    );
    assert.ok(
      leaderViewSource.includes('<span className="font-semibold text-[#BF3A1B]">{leaderDisplayName}</span>')
    );
  });

  it('5. Conserva intactos los demás elementos de presentación y funcionalidades', () => {
    assert.ok(leaderViewSource.includes('Lidacta · Mentora Sr.'));
    assert.ok(leaderViewSource.includes('toggleVoicePlayback(msg.text, msg.id)'));
    assert.ok(leaderViewSource.includes("toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })"));
    assert.ok(leaderViewSource.includes('data-testid="stage6-return-guidance-box"'));
    assert.ok(leaderViewSource.includes(STAGE6_RETURN_GUIDANCE_EXACT_TEXT));
    assert.ok(leaderViewSource.includes('handleAdvanceToStage6'));
  });
});
