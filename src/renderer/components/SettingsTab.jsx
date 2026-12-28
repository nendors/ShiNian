import React from 'react';
import {ReleaseCheckPanel} from './ReleaseCheckPanel.jsx';

export function SettingsTab({ state, onSavePreferences, onOpenAdvanced }) {
  const updatePref = patch => onSavePreferences(patch);


  return (
    <>
      <article className="panel">
        <div className="row"><h3>常用设置</h3><button onClick={onOpenAdvanced}>打开高级设置（开发者模式）</button></div>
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
        <h3 className="settings-subhead">启动与后台</h3>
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

      <article className="panel">
        <h3>整理与数据安全</h3>
        <p>采用当前已保存的整理策略；文件冲突默认按规则安全处理，历史和恢复记录不会因为升级而清空。</p>
        <p>已配置 {(state.syncProtectedRoots||[]).length} 个同步保护目录。同步目录及日期归档策略可在高级设置调整。</p>
      </article>
      <ReleaseCheckPanel/>
      <article className="panel">
        <h3>关于拾年 · 开源许可</h3>
        <p>Copyright © 2026 ShiNian contributors. 2.0 起采用 GNU General Public License v3.0（GPL-3.0-only）。本软件按现状提供，不附带担保；你可以依许可证重新分发和修改。</p>
        <p>完整许可证、旧版 ISC 版权及第三方许可声明均随安装包提供。对应版本源码及构建说明：github.com/nendors/ShiNian/releases。</p>
      </article>
    </>
  );
}
