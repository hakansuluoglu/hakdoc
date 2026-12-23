import { expect, test } from './harness';

// Voice 1.18.1: it loads, registers its commands and settings tab, and its controls appear where it
// puts them (ribbon, status bar, player pane). Speech itself needs a provider account.
const COMMANDS = [
  'decrease-speed', 'download-audio', 'fast-forward-audio', 'increase-speed', 'next-speaker', 'open-player', 'pause-audio', 'play-075',
  'play-085', 'play-115', 'play-125', 'play-audio', 'play-or-stop-audio', 'rewind-audio', 'show-whats-new', 'stop-audio',
];

test('Voice registers its commands and settings and shows its controls', async ({ open }) => {
  const s = await open({
    name: 'voice',
    plugins: ['voice'],
    notes: { 'Speech.md': '# Speech\n\nRead this paragraph aloud, slowly, as if to a full room.\n' },
  });
  const { page } = s;
  const player = page.locator('.workspace-leaf-content[data-type="voice-player-view"]');
  await s.openNote('Speech.md', 'source');

  await s.check('the plugin registers its sixteen commands and its settings tab', async () => {
    const state = await page.evaluate(() => {
      const app = (window as any).app;
      return {
        commands: Object.keys(app.commands.commands).filter((id) => id.startsWith('voice:')).map((id) => id.slice(6)).sort(),
        tab: app.setting.pluginTabs.some((tab: any) => tab.id === 'voice'),
        view: 'voice-player-view' in app.viewRegistry.viewByType,
      };
    });
    expect(state).toEqual({ commands: [...COMMANDS].sort(), tab: true, view: true });
  });

  await s.check('its first-run "What\'s new" dialog is shown and can be closed', async () => {
    const dialog = page.locator('.modal-container .modal', { hasText: "What's new in Voice" });
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await expect(dialog.locator('button', { hasText: 'Open Voice player' })).toBeVisible();
    await s.shot('whats new dialog');
    await dialog.locator('button', { hasText: /^Close$/ }).click();
    await expect(dialog).toBeHidden();
  });

  await s.check('its two ribbon buttons are where ribbon buttons go', async () => {
    const titles = await page.evaluate(() => (window as any).app.workspace.leftRibbon.items.filter((item: any) => !item.hidden).map((item: any) => item.title));
    expect(titles).toEqual(expect.arrayContaining(['Voice read text', 'Open Voice player']));
    if (!s.isPhone) {
      await expect(page.locator('.side-dock-ribbon-action[aria-label="Voice read text"] svg')).toBeVisible();
      await expect(page.locator('.side-dock-ribbon-action[aria-label="Open Voice player"] svg')).toBeVisible();
    }
  });

  if (s.isPhone) {
    s.blocked('its status bar control shows the voice and the speed', 'the phone layout has no status bar, as on the reference mobile app; the same controls are in the player pane');
  } else {
    await s.check('its status bar control shows the voice and the speed', async () => {
      const item = page.locator('.status-bar .status-bar-item.plugin-voice');
      await expect(item).toBeVisible();
      await expect(item).toContainText('Stephen');
      await expect(item).toContainText('1.0x');
    });
  }

  await s.check('the ribbon button opens the player pane in the right sidebar with the active note as its title', async () => {
    await s.ribbon('Open Voice player');
    await expect(player).toBeVisible();
    await expect(player.locator('.voice-player-title')).toHaveText('Speech');
    const where = await page.evaluate(() => {
      const app = (window as any).app;
      const leaf = app.workspace.getLeavesOfType('voice-player-view')[0];
      return { inRightSidebar: leaf?.getRoot() === app.workspace.rightSplit, sidebarOpen: !app.workspace.rightSplit.collapsed };
    });
    expect(where).toEqual({ inRightSidebar: true, sidebarOpen: true });
    await s.shot('player pane');
  });

  await s.check('the player has its transport buttons, each with a name, and its provider and voice lists', async () => {
    for (const name of ['Previous track', 'Rewind', 'Fast-forward', 'Next track', 'Slower', 'Faster']) await expect(player.locator(`button[aria-label="${name}"]`)).toBeVisible();
    await expect(player.locator('button.voice-player-play')).toBeVisible();
    await expect(player.locator('select[aria-label="Speech provider"] option')).toHaveText(['AWS Polly', 'ElevenLabs', 'Google Cloud', 'Azure Speech', 'OpenAI', 'MiniMax']);
    await expect(player.locator('select[aria-label="Voice"]')).toHaveValue('Stephen');
  });

  await s.check('the speed buttons change the speed shown in the player and saved in the plugin data', async () => {
    await player.locator('button[aria-label="Faster"]').click();
    await expect(player.locator('.voice-player-speed-value')).not.toHaveText('1.0×');
    const shown = await player.locator('.voice-player-speed-value').innerText();
    await expect
      .poll(async () => ((await s.exists('.obsidian/plugins/voice/data.json')) ? String(JSON.parse(await s.read('.obsidian/plugins/voice/data.json')).SPEED ?? '') : ''), { timeout: 10_000 })
      .toBe(String(parseFloat(shown)));
  });

  await s.check('the settings tab lists the provider, playback and saving settings', async () => {
    await page.evaluate(() => (window as any).app.setting.open());
    const dialog = page.locator('.modal.mod-settings');
    await dialog.locator('.vertical-tab-nav-item', { hasText: 'Voice' }).click();
    const names = dialog.locator('.vertical-tab-content .setting-item-name');
    await expect(names.filter({ hasText: /^Speech provider$/ })).toBeVisible();
    await expect(names.filter({ hasText: /^Rewind interval$/ })).toBeVisible();
    await expect(names.filter({ hasText: /^Save location$/ })).toBeVisible();
    await expect(names.filter({ hasText: /^AWS Access Key ID$/ })).toBeVisible();
    await s.shot('settings tab');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  s.blocked('a note is read aloud', 'needs an account with one of the six speech providers; no credentials are used in a conformance run and no request leaves the machine');
});
