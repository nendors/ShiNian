import React from 'react';
import {ReleaseCheckPanel} from './ReleaseCheckPanel.jsx';
import {AppSweepPanel} from './AppSweepPanel.jsx';
import {TemporaryReviewPanel} from './TemporaryReviewPanel.jsx';
import {RecycleReviewPanel} from './RecycleReviewPanel.jsx';
import {SyncProtectionPanel} from './SyncProtectionPanel.jsx';

export function SettingsTab({ hidden, state, onSavePreferences, onSaveDatePolicy }) {
  const updatePref = patch => onSavePreferences(patch);

  const updateDate = patch => onSaveDatePolicy(patch);

  return (
    <section id="settings" className={`tab preferences${hidden ? ' hidden' : ''}`}>
      <article className="panel">
        <h3>外观</h3>
        <div className="preference-row">
          <div>主题模式<p>跟随系统时，系统外观变化会立即同步。</p></div>
          <select
            id="themeMode"
            aria-label="主题模式"
            value={state.theme || 'system'}
            onChange={e => updatePref({ theme: e.target.value })}
          >
            <option value="system">跟随系统</option>
            <option value="light">浅色</option>
            <option value="dark">深色</option>
          </select>
        </div>
      </article>

      <article className="panel keyword-panel">
        <h3>启动与后台</h3>
        <label className="preference-row">
          <div>
            开机自动启动
            <p id="startupHint">
              {state.startupAvailable
                ? (state.startupPlatform==='darwin'?'登录 macOS 时注册系统登录项；需系统设置允许，未公证版本可能无法注册。':state.startupPlatform==='linux'?'通过当前桌面的 XDG 登录启动配置，使用本机稳定的程序路径。':'登录 Windows 后启动到通知区。')
                : '开发环境不注册自启动；请在受支持的正式打包版中启用。'}
            </p>
            {state.startupStatus==='requires-approval'&&<p>等待 macOS 系统批准登录项。</p>}
          </div>
          <input
            id="startupEnabled"
            type="checkbox"
            checked={!!state.startup}
            disabled={!state.startupAvailable}
            onChange={e => updatePref({ startup: e.target.checked })}
          />
        </label>
        <p>关闭工作台会隐藏到通知区。需要结束运行时，请在托盘菜单选择「退出拾年」。</p>
      </article>

      <SyncProtectionPanel state={state} onSavePreferences={onSavePreferences}/>
      <TemporaryReviewPanel/>
      <RecycleReviewPanel/>
      <AppSweepPanel/>
      <article className="panel">
        <h3>日期归档</h3>
        <label className="preference-row">
          <div>
            按文件名中的年份归档
            <p>仅当文件名包含「YYYY年」（如「2024年_发票.pdf」）时优先按该年份归档；不含「年」字样或关闭时按文件日期归档。{state.startupPlatform==='linux'?' Linux 原生文件系统通常不允许写创建日期，仅根据名称归档，不伪造文件系统创建时间。':''}</p>
          </div>
          <input
            id="date_enabled"
            type="checkbox"
            checked={!!state.datePolicy?.enabled}
            onChange={e => updateDate({ enabled: e.target.checked })}
          />
        </label>
        <label className="preference-row">
          <div>
            照片优先使用拍摄日期
            <p>读取 JPG / TIFF 的 EXIF 拍摄时间；文件名含年份时仍以名称年份为准，不会改写文件时间。</p>
          </div>
          <input
            id="date_exif"
            type="checkbox"
            checked={state.datePolicy?.exif !== false}
            onChange={e => updateDate({ exif: e.target.checked })}
          />
        </label>
        <label className="preference-row">
          <div>
            自动监测归档目录并纠偏
            <p>持续监测归档目录内的文件；当发现年份、关键词分类不对或直接放入根目录的文件时，自动移至正确位置并清理空目录。</p>
          </div>
          <input
            id="watchArchive"
            type="checkbox"
            checked={state.watchArchive !== false}
            onChange={e => updatePref({ watchArchive: e.target.checked })}
          />
        </label>
      </article>
      <ReleaseCheckPanel/>
      <article className="panel">
        <h3>关于拾年 · 开源许可</h3>
        <p>Copyright © 2026 ShiNian contributors. 2.0 起采用 GNU General Public License v3.0（GPL-3.0-only）。本软件按现状提供，不附带担保；你可以依许可证重新分发和修改。</p>
        <p>完整许可证、旧版 ISC 版权及第三方许可声明均随安装包提供。对应版本源码及构建说明：github.com/nendors/ShiNian/releases。</p>
      </article>
    </section>
  );
}
