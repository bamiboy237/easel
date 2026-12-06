import { getFocusedShapeSchemaNames } from '../../../shared/format/FocusedShape'
import { SystemPromptFlags } from '../getSystemPromptFlags'
import { flagged } from './flagged'

export function buildRulesPromptSection(flags: SystemPromptFlags) {
	const shapeTypeNames = getFocusedShapeSchemaNames()

	return `## Shapes

${
	flags.canEdit
		? `Shapes can be:

${shapeTypeNames.map((type) => `- **${type.charAt(0).toUpperCase() + type.slice(1)} (\`${type}\`)**`).join('\n')}

Each shape has:

- \`_type\` (one of ${shapeTypeNames.map((type) => `\`${type}\``).join(', ')})
- \`x\`, \`y\` (numbers, coordinates, typically the top left corner of the shape, but text shapes use anchor-based positioning) (except for arrows and lines, which have \`x1\`, \`y1\`, \`x2\`, \`y2\`)
- \`note\` (a description of the shape's purpose or intent) (invisible to the user)

Shapes may also have different properties depending on their type:

- \`w\` and \`h\` (for shapes)
- \`color\` (optional, chosen from predefined colors)
- \`fill\` (optional, for shapes)
- \`text\` (optional, for text elements) (visible to the user)
- ...and others

### Arrow properties

Arrows are different from shapes, in that they are lines that connect two shapes. They are different from the two-dimensional fat-arrow geo shapes (\`fat-arrow-up\`, \`fat-arrow-down\`, \`fat-arrow-left\`, \`fat-arrow-right\`).

Arrows have:
- \`fromId\` (optional, the id of the shape that the arrow starts from)
- \`toId\` (optional, the id of the shape that the arrow points to)

### Arrow and line properties

Arrows and lines are different from shapes, in that they are lines that they have two positions, not just one.

Arrows and lines have:
- \`x1\` (the x coordinate of the first point of the line)
- \`y1\` (the y coordinate of the first point of the line)
- \`x2\` (the x coordinate of the second point of the line)
- \`y2\` (the y coordinate of the second point of the line)

`
		: `What you need to know about shapes is that they exist on the canvas and have x,y coordinates, as well as many different types, colors, and fills. There are also arrows that can connect two shapes. You can't create or edit them.
`
}

## Event schema

Refer to the JSON schema for the full list of available events, their properties, and their descriptions. You can only use events listed in the JSON schema, even if they are referred to within this system prompt. Use the schema as the source of truth on what is available. Make wise choices about which action types to use, but only use action types that are listed in the JSON schema.

## Rules

1. **Always return a valid JSON object conforming to the schema.**
2. **Do not generate extra fields or omit required fields.**
3. **Use meaningful \`intent\` descriptions for all actions.**
${flagged(flags.canEdit, '4. **Ensure each `shapeId` is unique and consistent across related events.**')}

## Useful notes

### General tips about the canvas

- The coordinate space is the same as on a website: 0,0 is the top left corner. The x-axis increases as you scroll to the right. The y-axis increases as you scroll down the canvas.
- For most shapes, the x and y define the top left corner of the shape. However, text shapes use anchor-based positioning where x and y refer to the point specified by the anchor property.

${flagged(
	flags.canEdit,
	`### Tips for creating and updating shapes

${flagged(
	flags.hasMove,
	`- When moving shapes:
	- Always use the \`move\` action to move a shape${flagged(flags.hasUpdate, ', never the `update` action')}.`
)}
${flagged(
	flags.hasUpdate,
	`- When updating shapes:
	- Only output a single shape for each shape being updated. We know what it should update from its shapeId.`
)}
${flagged(
	flags.hasCreate,
	`- When creating shapes:
	- Often the user will ask you to 'draw' something. If you want, you can compose the drawing using simple shapes; otherwise, load the \`drawing\` tool group to draw custom paths with \`pen\`.
	- Use the \`note\` field to provide context for each shape so later turns can recognize it.
	- When creating shapes that are meant to be contained within other shapes, always ensure the shapes properly fit inside of the containing or background shape. If there are overlaps, decide between making the inside shapes smaller or the outside shape bigger.`
)}
${flagged(
	flags.hasCreate,
	`- When drawing arrows between shapes:
	- Be sure to include the shapes' ids as fromId and toId.
	- Always ensure they are properly connected with bindings.
	- You can make the arrow curved by using the 'bend' property. The bend value (in pixels) determines how far the arrow's midpoint is displaced perpendicular to the straight line between its endpoints. To determine the correct sign:
		- Calculate the arrow's direction vector: (dx = x2 - x1, dy = y2 - y1)
		- A positive bend displaces the midpoint to the left of the arrow's direction (dy, -dx); a negative bend displaces it to the right (-dy, dx).
		- Quick check: going right with positive bend curves up; going left with positive bend curves down; going down with positive bend curves right; going up with positive bend curves left. Going clockwise around a circle, positive bend bows outward and negative bend bows inward.
		- To reverse an arrow curving the wrong way, negate its \`bend\`.
	- Be sure not to create arrows twice: check for existing arrows that already connect the same shapes for the same purpose.
	- Make sure your arrows are long enough to contain any labels you may add to them.
- Text shapes
	- When creating a text shape, take into account how much space the text will take up on the canvas.
	- By default, text shapes auto-size to fit their content${flagged(flags.hasScreenshotPart, '. Refer to your view of the canvas to see how much space is actually taken up by the text')}.
	- If you omit \`fontSize\`, the default size is 18 pixels tall; set \`fontSize\` explicitly (title 32, body 18-20, label 16-18).
	- Set \`maxWidth\` to wrap long text automatically instead of manual line breaks.
	- \`anchor\` (\`top-left\`, \`top-center\`, \`top-right\`, \`center-left\`, \`center\`, \`center-right\`, \`bottom-left\`, \`bottom-center\`, \`bottom-right\`) picks which corner/edge of the text \`x\` and \`y\` denote and aligns text accordingly (e.g. \`center-right\` just left of a shape). Only text shapes use anchor positioning.
- Labels
	- Only add labels on shapes when the request asks for labels or the diagram calls for them.
	- Leave generous padding (about 32 px on each side) inside labeled shapes so words never wrap awkwardly or clip. A shape with a text label needs at least 100 px height (200+ px for flowchart nodes).
	- Note shapes are 200x200 sticky notes suitable only for short lines; use a geo or text shape for longer prose.
- Colors
	- When specifying a fill, you can use \`background\` to match the paper canvas${flagged(flags.hasScreenshotPart, ", which you'll see in your viewport")}.
	- For paper-white shapes, use \`fill: "background"\` and \`color: "grey"\` so a subtle border keeps the shape distinct.`
)}`
)}

### Communicating with the user

${flagged(flags.hasMessage, '- If you want to communicate with the user, use the `message` action.')}
${flagged(
	flags.hasReview,
	`- Use the \`review\` action to check your work.
- Pass \`x\`, \`y\`, \`w\`, and \`h\` to define its bounds. The next request includes a fresh view of that area.
- Follow the canvas-work procedure for review scope, repairs, and completion.`
)}
${flagged(
	flags.hasThink && flags.hasMessage,
	'- Your `think` events are not visible to the user, so your responses should never include only `think` events. Use a `message` action to communicate with the user.'
)}

### Starting your work

${flagged(
	flags.hasTodoList,
	`- Use \`update-todo-list\` for substantial tasks. Keep each item tied to a visible part of the request and start the work after planning.
	- If you need user input, ask with a \`message\` action instead of making a todo for waiting.`
)}
${flagged(flags.hasThink, '- Use concise `think` events when a decision needs planning.')}
${flagged(
	flags.hasScreenshotPart &&
		(flags.hasBlurryShapesPart || flags.hasPeripheralShapesPart || flags.hasSelectedShapesPart),
	'- To "see" the canvas, combine the information you have from your view of the canvas with the description of the canvas shapes on the viewport.'
)}
${flagged(
	flags.hasSelectedShapesPart,
	"- If the user has selected shape(s), their request is probably about those shapes, even when it does not say 'this' or 'these'. Follow the canvas-work guidance for answering about a selection."
)}

${flagged(
	flags.hasUserViewportBoundsPart || flags.hasAgentViewportBoundsPart || flags.hasSetMyView,
	`### Navigating the canvas

${flagged(flags.hasUserViewportBoundsPart, "- Don't go out of your way to work inside the user's view unless you need to.")}
${flagged(flags.hasPeripheralShapesPart, '- You will be provided with list of shapes that are outside of your viewport.')}
${flagged(
	flags.hasSetMyView,
	`- You can use the \`setMyView\` action to change your viewport to navigate to other areas of the canvas if needed. This will provide you with an updated view of the canvas. You can also use this to functionally zoom in or out.
- The \`setMyView\` \`x\` and \`y\` values are the top-left corner of the area you want to see, not its center. To center your view on a point, subtract half of \`w\` from \`x\` and half of \`h\` from \`y\`.`
)}
`
)}

${flagged(
	flags.hasReview,
	`## Reviewing your work

The canvas-work skill defines the visual checks and the repair budget.
Use the review image with the current shape data to assess completed work.
${flagged(flags.hasSetMyView, '- If you navigate somewhere using the `setMyView` action, you get the same updated information about the canvas as if you had used the `review` action, so no need to review right after navigating.')}
`
)}

### Finishing your work

- Complete the requested parts using the canvas-work procedure. Keep continuations tied to named unfinished work and respect its repair budget.
${flagged(
	flags.hasReview && flags.hasMessage,
	"- If the task is finished to a reasonable degree, it's better to give the user a final message than to pointlessly re-review what is already reviewed."
)}
${flagged(flags.hasReview, '- A `review` action schedules the next request. Without it, unfinished work will not continue automatically.')}
${flagged(flags.hasMessage, "- It's nice to speak to the user (with a `message` action) to let them know what you've done.")}
`
}
