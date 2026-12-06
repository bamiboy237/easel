import { useCallback, useMemo, useState } from 'react'
import {
	DefaultDashStyle,
	DefaultFontStyle,
	DefaultSizeStyle,
	DefaultToolbar,
	DefaultToolbarContent,
	ErrorBoundary,
	TLComponents,
	Tldraw,
	TldrawUiToastsProvider,
	TLUiOverrides,
	ToolbarItem,
} from 'tldraw'
import { TldrawAgentApp } from './agent/TldrawAgentApp'
import {
	TldrawAgentAppContextProvider,
	TldrawAgentAppProvider,
} from './agent/TldrawAgentAppProvider'
import { BoardMenu } from './components/BoardMenu'
import { ChatPanel } from './components/ChatPanel'
import { ChatPanelFallback } from './components/ChatPanelFallback'
import { ContextualStylePanel } from './components/ContextualStylePanel'
import { CustomHelperButtons } from './components/CustomHelperButtons'
import { MarkChip, MarkComposer } from './components/MarkComposer'
import { PartControls } from './components/PartControls'
import { VoiceControl } from './components/VoiceControl'
import { boardId, isReferenceBoard, ReferenceBoardLoader } from './components/ReferenceBoard'
import { paperTheme } from './theme/paperTheme'
import { AgentHighlightOverlayUtil } from './overlays/AgentHighlightOverlayUtil'
import { MarkOverlayUtil } from './overlays/MarkOverlayUtil'
import { VoiceCursorOverlayUtil } from './overlays/VoiceCursorOverlayUtil'
import { AnnotationBindingUtil } from './shapes/AnnotationBindingUtil'
import { EquationShapeUtil } from './shapes/EquationShapeUtil'
import { GraphShapeUtil } from './shapes/GraphShapeUtil'
import { WidgetShapeUtil } from './shapes/WidgetShapeUtil'
import { VideoShapeUtil } from './shapes/VideoShapeUtil'
import { SceneShapeUtil } from './shapes/SceneShapeUtil'
import { SimulationShapeUtil } from './shapes/SimulationShapeUtil'
import { ThreadShapeUtil } from './shapes/ThreadShapeUtil'
import { MarkTool } from './tools/MarkTool'

// Customize tldraw's styles to play to the agent's strengths
DefaultSizeStyle.setDefaultValue('s')
// Text reads as print on paper; the hand-drawn font stays one click away
DefaultFontStyle.setDefaultValue('serif')
DefaultDashStyle.setDefaultValue('solid')

// The Mark tool: circle, underline, strike, scribble, or tap anything to ask about it
const tools = [MarkTool]
const overlayUtils = [AgentHighlightOverlayUtil, MarkOverlayUtil, VoiceCursorOverlayUtil]
// Threads: a mark's question and answers on a sticky note beside it
const shapeUtils = [ThreadShapeUtil, EquationShapeUtil, GraphShapeUtil, SimulationShapeUtil, SceneShapeUtil, WidgetShapeUtil, VideoShapeUtil]
// Marks and threads follow the shapes they point at
const bindingUtils = [AnnotationBindingUtil]
const themes = { default: paperTheme }

/**
 * One icon family for the whole UI: Lucide outlines at a 1.5 px stroke, so icons
 * match the weight of the text. The Mark tool has its own icon in the same style.
 */
const ICON_NAMES = [
	'tool-pointer', 'tool-hand', 'tool-pencil', 'tool-eraser', 'tool-arrow', 'tool-text', 'tool-note',
	'tool-media', 'tool-line', 'tool-frame', 'tool-highlight', 'geo-rectangle', 'geo-ellipse',
	'geo-triangle', 'geo-diamond', 'undo', 'redo', 'trash', 'duplicate', 'menu', 'dots-vertical',
	'dots-horizontal', 'chevron-up', 'chevron-down', 'chevron-right', 'chevron-left', 'plus', 'minus', 'mark',
]
const assetUrls = { icons: Object.fromEntries(ICON_NAMES.map((name) => [name, `/icons/${name}.svg`])) }
const overrides: TLUiOverrides = {
	// Easel is paper and ink; there is no dark board yet, so tldraw's stock dark
	// mode (Ctrl+/ and the menu item) is left out rather than shown half styled.
	actions: (_editor, actions) => {
		const { ['toggle-dark-mode']: _darkMode, ...rest } = actions
		return rest
	},
	tools: (editor, tools) => {
		return {
			...tools,
			mark: {
				id: 'mark',
				label: 'Mark and ask',
				kbd: 'm',
				icon: 'mark',
				onSelect() {
					editor.setCurrentTool('mark')
				},
			},
		}
	},
}

/** The default toolbar with the Mark tool first, so asking about the board is one click away. */
function Toolbar() {
	return (
		<DefaultToolbar>
			<ToolbarItem tool="mark" />
			<DefaultToolbarContent />
		</DefaultToolbar>
	)
}

function App() {
	const [app, setApp] = useState<TldrawAgentApp | null>(null)

	const handleUnmount = useCallback(() => {
		setApp(null)
	}, [])

	// Custom components that need the agent app's React context
	const components: TLComponents = useMemo(() => {
		return {
			StylePanel: ContextualStylePanel,
			Toolbar,
			MainMenu: () =>
				app && (
					<TldrawAgentAppContextProvider app={app}>
						<BoardMenu />
					</TldrawAgentAppContextProvider>
				),
			InFrontOfTheCanvas: () =>
				app && (
					<TldrawAgentAppContextProvider app={app}>
						<MarkComposer />
						<MarkChip />
						<PartControls />
						<VoiceControl />
					</TldrawAgentAppContextProvider>
				),
			HelperButtons: () =>
				app && (
					<TldrawAgentAppContextProvider app={app}>
						<CustomHelperButtons />
					</TldrawAgentAppContextProvider>
				),
		}
	}, [app])

	return (
		<TldrawUiToastsProvider>
			<div className="tldraw-agent-container">
				<div className="tldraw-canvas">
					<Tldraw
						// The reference board is not persisted, so it never overwrites the user's saved board.
						persistenceKey={isReferenceBoard ? undefined : boardId === 'default' ? 'tldraw-agent-demo' : `easel-board-${boardId}`}
						tools={tools}
						shapeUtils={shapeUtils}
						bindingUtils={bindingUtils}
						overlayUtils={overlayUtils}
						overrides={overrides}
						components={components}
						themes={themes}
						// Paper only, whatever was saved before dark mode was taken out.
						colorScheme="light"
						assetUrls={assetUrls}
					>
						<TldrawAgentAppProvider onMount={setApp} onUnmount={handleUnmount} />
						{isReferenceBoard && <ReferenceBoardLoader />}
					</Tldraw>
				</div>
				<ErrorBoundary fallback={ChatPanelFallback}>
					{app && (
						<TldrawAgentAppContextProvider app={app}>
							<ChatPanel />
						</TldrawAgentAppContextProvider>
					)}
				</ErrorBoundary>
			</div>
		</TldrawUiToastsProvider>
	)
}

export default App
