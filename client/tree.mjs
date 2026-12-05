/**
 * 右侧栏「OpenViking」页签（片段）：资源与技能两个大块，共四个入口。
 *
 *   私有资源 viking://~/resources     公共资源 viking://resources
 *   私有技能 viking://~/skills        公共技能 viking://agent/skills
 *
 * 顶部一排四个切换（不是四个独立页签），点哪个下面就换哪个内容。
 * 资源两块按文件树做：面包屑 + 逐级展开，文件夹点击展开目录、右上角箭头看 L0/L1，
 * 文件点击直接打开；文件夹和文件都能 @ 到输入框。
 * 技能两块只有列表：点一条等于敲了 / 召回，把 SKILL.md 整篇和包内文件路径注进输入框。
 *
 * 数据全部来自宿主路由 /openviking-expand/*；本组件不直连 OpenViking。
 */

var OVX_BROWSE_TAB = 'openviking:browse'
var OVX_ITEM_TAB = 'openviking:item'

/** 技能列表一次渲染多少条；200 只是单页大小，不是技能总数上限。 */
var OVX_SKILL_PAGE_SIZE = 200

/** 四个入口：两个资源根、两个技能根。 */
var OVX_SCOPES = [
  { id: 'private-resource', kind: 'resource', label: '私有资源', title: '私有 Resource', root: 'viking://~/resources' },
  { id: 'public-resource', kind: 'resource', label: '公共资源', title: '公共 Resource', root: 'viking://resources' },
  { id: 'private-skill', kind: 'skill', label: '私有技能', title: '私有 Skill', root: 'viking://~/skills' },
  { id: 'public-skill', kind: 'skill', label: '公共技能', title: '公共 Skill', root: 'viking://agent/skills' },
]

function ovxScopeById(id) {
  for (var index = 0; index < OVX_SCOPES.length; index += 1) {
    if (OVX_SCOPES[index].id === id) return OVX_SCOPES[index]
  }
  return OVX_SCOPES[0]
}

/* ── 图标 ──────────────────────────────────────────────────────────────── */
function OvxSvg(props) {
  return h('svg', {
    width: props.size || 14,
    height: props.size || 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: props.strokeWidth || 1.4,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  }, props.children)
}

function OvxChevron() {
  return h(OvxSvg, { size: 12 }, h('path', { d: 'M6 3.5 10.5 8 6 12.5' }))
}

function OvxFolderIcon(props) {
  if (props.open === true) {
    return h(OvxSvg, null,
      h('path', { d: 'M1.8 12.6V4.2a1 1 0 0 1 1-1h3.1l1.3 1.5h5a1 1 0 0 1 1 1v.9' }),
      h('path', { d: 'M1.8 12.6l1.7-4.5a1 1 0 0 1 .95-.65h8.9a1 1 0 0 1 .96 1.3l-1.3 3.85a1 1 0 0 1-.95.65H2.8a1 1 0 0 1-1-.65Z' }))
  }
  return h(OvxSvg, null, h('path', { d: 'M1.8 12.4V4.2a1 1 0 0 1 1-1h3.1l1.3 1.5h5a1 1 0 0 1 1 1v6.7a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1Z' }))
}

function OvxFileIcon() {
  return h(OvxSvg, null,
    h('path', { d: 'M4 1.8h5l3 3v9.4H4z' }),
    h('path', { d: 'M9 1.8v3.2h3.2' }))
}

function OvxSkillIcon() {
  return h(OvxSvg, null,
    h('path', { d: 'M4.2 1.8 2.2 8l2 6.2' }),
    h('path', { d: 'M11.8 1.8 13.8 8l-2 6.2' }),
    h('path', { d: 'M9.4 4.6 6.6 11.4' }))
}

function OvxRefreshIcon() {
  return h(OvxSvg, { size: 13 }, h('path', { d: 'M13.2 8a5.2 5.2 0 1 1-1.6-3.75' }), h('path', { d: 'M13.4 2.2v3.1h-3.1' }))
}

function OvxArrowUpRight() {
  return h(OvxSvg, { size: 13 }, h('path', { d: 'M4.6 11.4 11 5' }), h('path', { d: 'M6.2 4.6H11.4V9.8' }))
}

function OvxSearchIcon() {
  return h(OvxSvg, { size: 12 }, h('circle', { cx: 7, cy: 7, r: 4.2 }), h('path', { d: 'M10.2 10.2 13.4 13.4' }))
}

/* ── 顶部四个切换 ──────────────────────────────────────────────────────── */
function OvxScopeSwitch(props) {
  return h('div', { className: 'ovx-switch', role: 'tablist', 'aria-label': 'OpenViking 内容' },
    OVX_SCOPES.map(function (scope) {
      var selected = scope.id === props.value
      return h('button', {
        key: scope.id,
        className: 'ovx-switchbtn',
        type: 'button',
        role: 'tab',
        'aria-selected': selected ? 'true' : 'false',
        title: scope.title + '（' + scope.root + '）',
        onClick: function () { if (!selected) props.onChange(scope.id) },
      }, scope.label)
    }))
}

/* ── 资源：文件树 ──────────────────────────────────────────────────────── */
function OvxResRow(props) {
  var entry = props.entry
  var depth = props.depth
  var isDir = entry.isDir === true
  var open = props.open === true
  var indent = 6 + depth * 13
  return h('div', {
    className: 'ovx-row',
    'data-open': open ? 'true' : undefined,
    role: 'treeitem',
    'aria-expanded': isDir ? (open ? 'true' : 'false') : undefined,
    title: entry.uri,
    style: { paddingLeft: indent + 'px' },
    onClick: function () { props.onActivate(entry, depth) },
  },
  h('span', { className: 'ovx-caret', 'data-open': open ? 'true' : 'false', 'data-empty': isDir ? 'false' : 'true' }, OvxChevron()),
  h('span', { className: 'ovx-rowicon' }, isDir ? h(OvxFolderIcon, { open: open }) : OvxFileIcon()),
  h('span', { className: 'ovx-name' }, entry.name),
  h('span', { className: 'ovx-actions' },
    h('button', {
      className: 'ovx-act ovx-at',
      type: 'button',
      title: isDir ? '把这个目录 @ 到输入框' : '把这个文件 @ 到输入框',
      'aria-label': '引用到输入框',
      onClick: function (event) { event.stopPropagation(); props.onReference(entry) },
    }, '@'),
    // 文件夹的右上角箭头：看 L0/L1。文件直接点开，没有箭头。
    isDir ? h('button', {
      className: 'ovx-act',
      type: 'button',
      title: '打开 L0 摘要 + L1 概览',
      'aria-label': '打开 L0/L1',
      onClick: function (event) { event.stopPropagation(); props.onOpen(entry) },
    }, OvxArrowUpRight()) : null,
  ))
}

function OvxHint(props) {
  return h('div', { className: 'ovx-hint', style: { paddingLeft: (10 + (props.depth || 0) * 13) + 'px' } }, props.children)
}

/** 面包屑：入口名 + 当前展开链；点哪一级就收回那一级之后的内容。 */
function OvxBreadcrumb(props) {
  var parts = [{ name: props.scope.label, index: 0 }]
  for (var index = 0; index < props.path.length; index += 1) {
    parts.push({ name: props.path[index].name, index: index + 1 })
  }
  var nodes = []
  for (var part = 0; part < parts.length; part += 1) {
    if (part > 0) nodes.push(h('span', { key: 'sep' + part, className: 'ovx-crumbsep' }, '/'))
    var isLast = part === parts.length - 1
    nodes.push(isLast
      ? h('span', { key: 'crumb' + part, className: 'ovx-crumb ovx-crumb-last', title: props.scope.root }, parts[part].name)
      : h('button', {
        key: 'crumb' + part,
        className: 'ovx-crumb ovx-crumbbtn',
        type: 'button',
        title: '回到这一级',
        onClick: function (index) { return function () { props.onJump(index) } }(parts[part].index),
      }, parts[part].name))
  }
  return h('div', { className: 'ovx-crumbbar' }, nodes)
}

/* ── 技能：列表 ────────────────────────────────────────────────────────── */
function OvxSkillRow(props) {
  var skill = props.skill
  var busy = props.busy === true
  return h('div', {
    className: 'ovx-row ovx-skillrow',
    role: 'listitem',
    'data-busy': busy ? 'true' : undefined,
    title: '点击召回：把 SKILL.md 注入输入框\n' + (skill.uri || ''),
    onClick: function () { if (!busy) props.onRecall(skill) },
  },
  h('span', { className: 'ovx-rowicon' }, OvxSkillIcon()),
  h('span', { className: 'ovx-skillmain' },
    h('span', { className: 'ovx-name ovx-mono' }, skill.name),
    skill.description !== '' ? h('span', { className: 'ovx-skilldesc' }, skill.description) : null),
  busy ? h('span', { className: 'ovx-spinner' }) : null)
}

/* ── 技能召回文本 ──────────────────────────────────────────────────────── */
/** 召回时插进输入框的整段文本：SKILL.md 全文 + 包内文件路径。 */
function ovxSkillRecallText(skill) {
  var lines = []
  lines.push('请使用这个 OpenViking 技能：' + skill.name)
  if (skill.description) lines.push('说明：' + skill.description)
  lines.push('技能根目录：' + (skill.rootUri || skill.uri))
  if (skill.skillMdUri) lines.push('SKILL.md：' + skill.skillMdUri)
  var files = Array.isArray(skill.files) ? skill.files : []
  if (files.length > 0) {
    lines.push('')
    lines.push('包内文件（需要时按 URI 自行读取，不要整包下载）：')
    for (var index = 0; index < files.length; index += 1) {
      lines.push('- ' + files[index].path + ' — ' + files[index].uri)
    }
    if (skill.filesTruncated === true) lines.push('- …（文件较多，只列了前 ' + files.length + ' 个）')
  }
  lines.push('')
  lines.push('以下是 SKILL.md 全文：')
  lines.push('')
  lines.push(skill.content === undefined || skill.content === null ? '' : skill.content)
  if (skill.contentTruncated === true) lines.push('')
  if (skill.contentTruncated === true) lines.push('（SKILL.md 内容过长，已截断）')
  return lines.join('\n')
}

/* ── 主组件 ────────────────────────────────────────────────────────────── */
function OvxTreeTab(props) {
  var ctx = props.ctx
  var service = props.service
  var sessionId = props.scope !== undefined && props.scope !== null ? props.scope.sessionId : undefined

  var bootstrapPair = ovxUseAsync(function () { return ovxRequest('/bootstrap') }, [])
  var bootstrap = bootstrapPair[0]

  var scopePair = React.useState(OVX_SCOPES[0].id)
  var scopeId = scopePair[0]
  var setScopeId = scopePair[1]
  var scope = ovxScopeById(scopeId)

  var nodesPair = React.useState({})
  var nodes = nodesPair[0]
  var setNodes = nodesPair[1]

  // 展开状态和面包屑按入口分开记：在两个资源根之间切换时不会串。
  var expandedPair = React.useState({})
  var expandedByScope = expandedPair[0]
  var setExpandedByScope = expandedPair[1]
  var pathPair = React.useState({})
  var pathByScope = pathPair[0]
  var setPathByScope = pathPair[1]

  var expanded = expandedByScope[scopeId] === undefined ? {} : expandedByScope[scopeId]
  var path = pathByScope[scopeId] === undefined ? [] : pathByScope[scopeId]
  var setExpanded = function (updater) {
    setExpandedByScope(function (previous) {
      var next = Object.assign({}, previous)
      next[scopeId] = updater(previous[scopeId] === undefined ? {} : previous[scopeId])
      return next
    })
  }
  var setPath = function (updater) {
    setPathByScope(function (previous) {
      var next = Object.assign({}, previous)
      next[scopeId] = updater(previous[scopeId] === undefined ? [] : previous[scopeId])
      return next
    })
  }

  var skillPair = React.useState({})
  var skillsByScope = skillPair[0]
  var setSkillsByScope = skillPair[1]

  var queryPair = React.useState({})
  var queries = queryPair[0]
  var setQueries = queryPair[1]

  var limitPair = React.useState({})
  var limits = limitPair[0]
  var setLimits = limitPair[1]

  var recallPair = React.useState(null)
  var recalling = recallPair[0]
  var setRecalling = recallPair[1]

  var toastPair = React.useState(null)
  var toast = toastPair[0]
  var setToast = toastPair[1]

  var inflight = React.useRef({})
  var skillInflight = React.useRef({})

  var ready = bootstrap.value !== null && bootstrap.value !== undefined
  var nodeLimit = ready && typeof bootstrap.value.nodeLimit === 'number' ? bootstrap.value.nodeLimit : 1000
  var skillLimit = ready && typeof bootstrap.value.skillLimit === 'number' ? bootstrap.value.skillLimit : 2000

  /* 资源：读一层目录 */
  var load = React.useCallback(function (uri) {
    if (typeof uri !== 'string' || uri === '') return
    if (inflight.current[uri] === true) return
    inflight.current[uri] = true
    setNodes(function (previous) {
      var next = Object.assign({}, previous)
      var old = previous[uri] !== undefined ? previous[uri] : null
      next[uri] = { loading: true, error: null, entries: old !== null ? old.entries : [], hasMore: false }
      return next
    })
    ovxRequest('/ls', { uri: uri }).then(function (result) {
      delete inflight.current[uri]
      setNodes(function (previous) {
        var next = Object.assign({}, previous)
        next[uri] = {
          loading: false,
          error: null,
          entries: result !== null && result !== undefined && Array.isArray(result.entries) ? result.entries : [],
          hasMore: result !== null && result !== undefined && result.hasMore === true,
        }
        return next
      })
    }, function (error) {
      delete inflight.current[uri]
      setNodes(function (previous) {
        var next = Object.assign({}, previous)
        next[uri] = { loading: false, error: ovxErrorText(error), entries: [], hasMore: false }
        return next
      })
    })
  }, [])

  /* 技能：读一个根下的全部技能 */
  var loadSkills = React.useCallback(function (target) {
    if (target === null || target === undefined) return
    if (skillInflight.current[target.id] === true) return
    skillInflight.current[target.id] = true
    setSkillsByScope(function (previous) {
      var next = Object.assign({}, previous)
      var old = previous[target.id] !== undefined ? previous[target.id] : null
      next[target.id] = { loading: true, error: null, skills: old !== null ? old.skills : [], total: old !== null ? old.total : 0 }
      return next
    })
    ovxRequest('/skills', { root: target.root }).then(function (result) {
      delete skillInflight.current[target.id]
      var list = result !== null && result !== undefined && Array.isArray(result.skills) ? result.skills : []
      setSkillsByScope(function (previous) {
        var next = Object.assign({}, previous)
        next[target.id] = {
          loading: false,
          error: null,
          skills: list,
          total: result !== null && result !== undefined && typeof result.total === 'number' ? result.total : list.length,
        }
        return next
      })
    }, function (error) {
      delete skillInflight.current[target.id]
      setSkillsByScope(function (previous) {
        var next = Object.assign({}, previous)
        next[target.id] = { loading: false, error: ovxErrorText(error), skills: [], total: 0 }
        return next
      })
    })
  }, [])

  React.useEffect(function () {
    if (!ready) return
    if (scope.kind === 'resource' && nodes[scope.root] === undefined) load(scope.root)
    if (scope.kind === 'skill' && skillsByScope[scope.id] === undefined) loadSkills(scope)
  }, [ready, scopeId, ready ? nodes[scope.root] === undefined : false])

  React.useEffect(function () {
    if (toast === null) return undefined
    var handle = setTimeout(function () { setToast(null) }, 2600)
    return function () { clearTimeout(handle) }
  }, [toast])

  var openEntry = function (entry) {
    if (service === null || service === undefined || typeof service.openTab !== 'function') {
      setToast('当前 DSH 没有可用的右侧栏打开接口')
      return
    }
    service.openTab({ type: OVX_ITEM_TAB, path: entry.uri, title: entry.name })
  }

  var referenceEntry = function (entry) {
    var target = ovxReferenceTargetOf(entry)
    var ok = ovxInsertUriReference(ctx, sessionId, target)
    setToast(ok ? ('已插入引用：' + target) : '当前会话没有可用的输入框')
  }

  /** 文件夹点击：展开/收起这一层，并把面包屑对齐到这一级。 */
  var activateEntry = function (entry, depth) {
    if (entry.isDir !== true) {
      openEntry(entry)
      return
    }
    var uri = entry.uri
    var willOpen = expanded[uri] !== true
    setExpanded(function (previous) {
      var next = Object.assign({}, previous)
      if (willOpen) next[uri] = true
      else delete next[uri]
      return next
    })
    setPath(function (previous) {
      var next = previous.slice(0, depth)
      if (willOpen) next.push({ name: entry.name, uri: uri })
      return next
    })
    if (willOpen && nodes[uri] === undefined) load(uri)
  }

  var jumpTo = function (index) {
    var removed = path.slice(index)
    if (removed.length === 0) return
    setExpanded(function (previous) {
      var next = Object.assign({}, previous)
      for (var step = 0; step < removed.length; step += 1) delete next[removed[step].uri]
      return next
    })
    setPath(path.slice(0, index))
  }

  var recallSkill = function (skill) {
    if (recalling !== null) return
    setRecalling(skill.name)
    ovxRequest('/skill', { name: skill.name, root: scope.root }).then(function (data) {
      var text = ovxSkillRecallText(data || skill)
      var ok = ovxInsertText(ctx, sessionId, text)
      setToast(ok ? ('已召回 ' + skill.name + '：SKILL.md 已注入输入框') : '当前会话没有可用的输入框')
    }, function (error) {
      setToast('召回失败：' + ovxErrorText(error))
    }).then(function () {
      setRecalling(null)
    })
  }

  var refresh = function () {
    if (scope.kind === 'skill') {
      skillInflight.current[scope.id] = false
      setSkillsByScope(function (previous) {
        var next = Object.assign({}, previous)
        delete next[scope.id]
        return next
      })
      loadSkills(scope)
      return
    }
    inflight.current = {}
    var openUris = Object.keys(expanded)
    setNodes({})
    setPath(function () { return [] })
    setExpanded(function () { return {} })
    load(scope.root)
    openUris.forEach(function (uri) { load(uri) })
  }

  /* ── 资源树渲染 ─────────────────────────────────────────────────────── */
  var renderNode = function (entry, depth, output) {
    var isDir = entry.isDir === true
    var open = expanded[entry.uri] === true
    output.push(h(OvxResRow, {
      key: entry.uri,
      entry: entry,
      depth: depth,
      open: open,
      onActivate: activateEntry,
      onReference: referenceEntry,
      onOpen: openEntry,
    }))
    if (!isDir || !open) return output
    var node = nodes[entry.uri]
    if (node === undefined) {
      output.push(h(OvxHint, { key: entry.uri + ':idle', depth: depth + 1 }, '…'))
      return output
    }
    if (node.error !== null) {
      output.push(h(OvxHint, { key: entry.uri + ':error', depth: depth + 1 }, '读取失败：' + node.error))
      return output
    }
    if (node.entries.length === 0) {
      output.push(h(OvxHint, { key: entry.uri + ':empty', depth: depth + 1 }, node.loading ? '加载中…' : '空目录'))
      return output
    }
    node.entries.forEach(function (child) { renderNode(child, depth + 1, output) })
    if (node.hasMore === true) {
      output.push(h(OvxHint, { key: entry.uri + ':more', depth: depth + 1 }, '条目较多，只显示前 ' + nodeLimit + ' 条'))
    }
    return output
  }

  var resRows = []
  var rootNode = nodes[scope.root]
  if (scope.kind === 'resource') {
    if (rootNode === undefined) {
      resRows.push(h('div', { key: 'root-loading', className: 'ovx-hint' }, h('span', { className: 'ovx-spinner' }), ' 读取 ' + scope.root + ' …'))
    } else if (rootNode.error !== null) {
      resRows.push(h('div', { key: 'root-error', className: 'ovx-state' },
        h('h3', null, '读取失败'),
        h('p', null, rootNode.error),
        h('code', null, scope.root),
        h('button', { className: 'ovx-btn', type: 'button', onClick: refresh }, '重试')))
    } else if (rootNode.entries.length === 0) {
      resRows.push(h('div', { key: 'root-empty', className: 'ovx-empty', style: { padding: '10px 12px' } }, rootNode.loading ? '加载中…' : '这个目录还是空的'))
    } else {
      rootNode.entries.forEach(function (entry) { renderNode(entry, 0, resRows) })
    }
  }

  /* ── 技能列表渲染 ───────────────────────────────────────────────────── */
  var skillRows = []
  var skillState = skillsByScope[scope.id]
  var query = queries[scope.id] === undefined ? '' : queries[scope.id]
  var shown = limits[scope.id] === undefined ? OVX_SKILL_PAGE_SIZE : limits[scope.id]
  if (scope.kind === 'skill') {
    if (skillState === undefined) {
      skillRows.push(h('div', { key: 'skill-loading', className: 'ovx-hint' }, h('span', { className: 'ovx-spinner' }), ' 读取技能…'))
    } else if (skillState.error !== null) {
      skillRows.push(h('div', { key: 'skill-error', className: 'ovx-state' },
        h('h3', null, '读取失败'),
        h('p', null, skillState.error),
        h('code', null, scope.root),
        h('button', { className: 'ovx-btn', type: 'button', onClick: refresh }, '重试')))
    } else {
      var needle = String(query).trim().toLowerCase()
      var filtered = skillState.skills.filter(function (skill) {
        if (needle === '') return true
        var name = String(skill.name || '').toLowerCase()
        var description = String(skill.description || '').toLowerCase()
        return name.indexOf(needle) >= 0 || description.indexOf(needle) >= 0
      })
      if (filtered.length === 0) {
        skillRows.push(h('div', { key: 'skill-empty', className: 'ovx-empty', style: { padding: '10px 12px' } },
          skillState.skills.length === 0 ? '这里还没有技能' : '没有匹配的技能'))
      } else {
        filtered.slice(0, shown).forEach(function (skill) {
          skillRows.push(h(OvxSkillRow, {
            key: skill.uri || skill.name,
            skill: skill,
            busy: recalling === skill.name,
            onRecall: recallSkill,
          }))
        })
        if (filtered.length > shown) {
          skillRows.push(h('div', { key: 'skill-more', className: 'ovx-more' },
            h('button', {
              className: 'ovx-btn',
              type: 'button',
              onClick: function () {
                setLimits(function (previous) {
                  var next = Object.assign({}, previous)
                  next[scope.id] = shown + OVX_SKILL_PAGE_SIZE
                  return next
                })
              },
            }, '显示更多（还有 ' + (filtered.length - shown) + ' 个）')))
        }
      }
    }
  }

  var body = null
  if (!ready) {
    body = bootstrap.loading
      ? h('div', { className: 'ovx-hint' }, h('span', { className: 'ovx-spinner' }), ' 读取 OpenViking 配置…')
      : h('div', { className: 'ovx-state' },
        h('h3', null, '无法读取插件配置'),
        h('p', null, 'DSH 没有响应 /openviking-expand/bootstrap。刷新页面或重启 DSH 后重试。'),
        h('button', { className: 'ovx-btn', type: 'button', onClick: bootstrapPair[2] }, '重试'))
  } else if (scope.kind === 'resource') {
    body = h('div', { className: 'ovx-pane' },
      h(OvxBreadcrumb, { scope: scope, path: path, onJump: jumpTo }),
      h('div', { className: 'ovx-tree', role: 'tree', 'aria-label': scope.label }, resRows))
  } else {
    body = h('div', { className: 'ovx-pane' },
      h('div', { className: 'ovx-search' },
        h('span', { className: 'ovx-searchicon' }, OvxSearchIcon()),
        h('input', {
          className: 'ovx-searchinput',
          type: 'search',
          value: query,
          spellCheck: false,
          placeholder: '搜索技能',
          'aria-label': '搜索技能',
          onChange: function (event) {
            var value = event.target.value
            setQueries(function (previous) {
              var next = Object.assign({}, previous)
              next[scope.id] = value
              return next
            })
          },
        })),
      h('div', { className: 'ovx-tree', role: 'list', 'aria-label': scope.label }, skillRows))
  }

  return h('div', { className: 'ovx-root' },
    h('div', { className: 'ovx-head' },
      h('span', { className: 'ovx-title' }, 'OpenViking'),
      h('button', {
        className: 'ovx-iconbtn',
        type: 'button',
        title: '刷新',
        'aria-label': '刷新',
        onClick: refresh,
      }, OvxRefreshIcon())),
    ready ? h(OvxScopeSwitch, { value: scopeId, onChange: setScopeId }) : null,
    body,
    toast !== null ? h('div', { className: 'ovx-toast' }, toast) : null)
}
