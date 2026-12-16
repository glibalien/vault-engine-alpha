import { type App, Notice, PluginSettingTab, Setting } from 'obsidian';
import type VaultEnginePlugin from './main.js';
import { connectEngine } from './engine/transport.js';
import { makeEngineClient } from './engine/client.js';
import { SEARCH_MODES, type SearchMode } from './search/search.js';

export class VaultSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: VaultEnginePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName('Engine URL')
      .setDesc('Engine’s MCP endpoint (ends in /mcp).')
      .addText((t) =>
        t
          .setPlaceholder('http://localhost:3334/mcp')
          .setValue(this.plugin.settings.engineUrl)
          .onChange(async (v) => {
            this.plugin.settings.engineUrl = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Bearer token')
      .setDesc('A service token (issue-service-token.ts --name obsidian-plugin).')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste token')
          .setValue(this.plugin.settings.token)
          .onChange(async (v) => {
            this.plugin.settings.token = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Curator URL')
      .setDesc('Curator’s MCP endpoint (ends in /mcp). Leave the token blank to disable curator tools.')
      .addText((t) =>
        t
          .setPlaceholder('http://localhost:3335/mcp')
          .setValue(this.plugin.settings.curatorUrl)
          .onChange(async (v) => {
            this.plugin.settings.curatorUrl = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('Curator token (optional)')
      .setDesc('A curator service token (issue-service-token.ts --name vault-obsidian --scope curate:read,curate:trigger). Blank = curator tools off.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste curator token')
          .setValue(this.plugin.settings.curatorToken)
          .onChange(async (v) => {
            this.plugin.settings.curatorToken = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Fireworks API key')
      .setDesc('Used for chat (same key the vault-chat server uses). Keys are read when a chat leaf opens — close and reopen the chat pane after changing them.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste Fireworks API key')
          .setValue(this.plugin.settings.fireworksApiKey)
          .onChange(async (v) => {
            this.plugin.settings.fireworksApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Anthropic API key')
      .setDesc('Optional — enables Claude models in the chat model picker. Keys are read when a chat leaf opens — close and reopen the chat pane after changing them.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste Anthropic API key')
          .setValue(this.plugin.settings.anthropicApiKey)
          .onChange(async (v) => {
            this.plugin.settings.anthropicApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('OpenRouter API key')
      .setDesc('Optional — enables OpenRouter-routed models in the chat model picker (discover them via the "Discover models" command). Keys are read when a chat leaf opens — close and reopen the chat pane after changing them.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste OpenRouter API key')
          .setValue(this.plugin.settings.openrouterApiKey)
          .onChange(async (v) => {
            this.plugin.settings.openrouterApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('OpenAI API key')
      .setDesc('Optional — enables OpenAI models in the chat model picker. Keys are read when a chat leaf opens — close and reopen the chat pane after changing them.')
      .addText((t) => {
        t.inputEl.type = 'password';
        t.setPlaceholder('paste OpenAI API key')
          .setValue(this.plugin.settings.openaiApiKey)
          .onChange(async (v) => {
            this.plugin.settings.openaiApiKey = v.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Default search mode')
      .setDesc('Ranking lane used by the vault search modal.')
      .addDropdown((d) => {
        for (const { value, label } of SEARCH_MODES) d.addOption(value, label);
        d.setValue(this.plugin.settings.searchMode).onChange(async (v) => {
          this.plugin.settings.searchMode = v as SearchMode;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName('Task chips in notes')
      .setDesc('Draw links to tasks in your notes (Live Preview and Reading view) as task chips: a box to tick the task, a priority dot and its due day, and a right-click menu to set its status or priority. Chat and Boards always draw them. A tick edits the task note itself, so it works without Engine.')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.taskChipsInNotes).onChange(async (v) => {
          this.plugin.settings.taskChipsInNotes = v;
          await this.plugin.saveSettings();
          this.plugin.redrawNoteChips();
        }),
      );

    new Setting(containerEl)
      .setName('Chips for every type')
      .setDesc('Draw links to notes of every type your vault defines as chips, not only links to tasks: the type\'s icon before the link, and a project\'s status or a meeting\'s day after it. Applies to notes (Live Preview and Reading view), chat and Boards. Right-click one to change the fields its type has: a status, a list of choices, a yes/no, a day, or all of them with Edit fields. The icons and fields are the ones in your schemas. They are read from Engine once and kept, so the chips work without it after that.')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.chipsForEveryType).onChange(async (v) => {
          this.plugin.settings.chipsForEveryType = v;
          await this.plugin.saveSettings();
          this.plugin.refreshNoteTypes();
          this.plugin.redrawNoteChips();
        }),
      );

    new Setting(containerEl)
      .setName('Fuller task chips')
      .setDesc('Also show a task\'s scheduled day and a mark while a task it is blocked by is still to do, and write Today, Tomorrow and Yesterday for those days. Applies to chips in notes, chat and Boards. The blocked mark needs the vault map to name your blocked-by field.')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.taskChipDetails).onChange(async (v) => {
          this.plugin.settings.taskChipDetails = v;
          await this.plugin.saveSettings();
          this.plugin.redrawNoteChips();
        }),
      );

    new Setting(containerEl)
      .setName('Task tools')
      .setDesc('Adds the commands "Convert line to task", "Create task", "Edit task" and "Create the Tasks board"; to the related notes panel: New task and Edit; and to a task chip\'s menu: Edit task, and its due and scheduled days. A task gets your task kind\'s folder, fields and defaults. Task notes are written inside Obsidian, so all of that works without Engine once the plugin has connected to it one time. "Create the Tasks board" saves a starter board of task views (Today, Upcoming, Overdue and more) and needs Engine. Bind hotkeys under Hotkeys.')
      .addToggle((t) =>
        t.setValue(this.plugin.settings.taskTools).onChange(async (v) => {
          this.plugin.settings.taskTools = v;
          await this.plugin.saveSettings();
          if (v) this.plugin.taskSchema.refresh();
          this.plugin.redrawRelatedPanels();
        }),
      );

    new Setting(containerEl)
      .setName('Test connection')
      .setDesc('Calls vault-stats and reports the node count.')
      .addButton((b) =>
        b
          .setButtonText('Test connection')
          .setCta()
          .onClick(async () => {
            b.setDisabled(true);
            let conn;
            try {
              conn = await connectEngine(this.plugin.settings.engineUrl, this.plugin.settings.token);
              const env = await makeEngineClient(conn.call).vaultStats();
              new Notice(env.ok ? `✓ connected — ${env.data?.node_count ?? '?'} nodes` : `✗ ${env.error?.message ?? 'failed'}`);
            } catch (e) {
              new Notice(`✗ ${e instanceof Error ? e.message : String(e)}`);
            } finally {
              await conn?.close().catch(() => {});
              b.setDisabled(false);
            }
          }),
      );
  }
}
