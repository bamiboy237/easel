/**
 * Parse a potentially incomplete JSON fragment streamed mid-action by closing
 * open strings, containers, and stripping incomplete trailing tokens.
 */
export function closeAndParseJson(input: string) {
	const stack: string[] = []
	let escaped = false
	let unicodeRemaining = 0

	for (let i = 0; i < input.length; i++) {
		const char = input[i]
		if (stack.at(-1) === '"') {
			if (unicodeRemaining > 0) {
				if (/[0-9a-fA-F]/.test(char)) {
					unicodeRemaining--
				} else {
					unicodeRemaining = 0
				}
			} else if (escaped) {
				escaped = false
				if (char === 'u') unicodeRemaining = 4
			} else if (char === '\\') {
				escaped = true
			} else if (char === '"') {
				stack.pop()
			}
			continue
		}
		if (char === '"') stack.push('"')
		else if (char === '{' || char === '[') stack.push(char)
		else if (char === '}' && stack.at(-1) === '{') stack.pop()
		else if (char === ']' && stack.at(-1) === '[') stack.pop()
	}

	let text = input
	// Trim an unfinished escape sequence (e.g. `\` or `\u12`) inside a string.
	if (stack.at(-1) === '"') {
		if (escaped) {
			text = text.slice(0, -1)
		} else if (unicodeRemaining > 0) {
			const cut = text.lastIndexOf('\\u')
			if (cut >= 0) text = text.slice(0, cut)
		}
		text += '"'
		stack.pop()
	}

	// Clean incomplete trailing JSON syntax outside strings so partial frames
	// stay parseable across token boundaries (commas, colons, keys, literals).
	text = text.trimEnd()
	if (text.endsWith(',')) {
		text = text.slice(0, -1)
	} else if (text.endsWith(':')) {
		text += 'null'
	} else if (/"[^"]*"\s*$/.test(text) && stack.at(-1) === '{') {
		// Unfinished property name like `{"a":1,"key"` — remove the dangling key.
		const withoutKey = text.replace(/,?\s*"[^"]*"\s*$/, '')
		if (withoutKey.length > 0 && withoutKey !== text) {
			text = withoutKey
		}
	} else if (/[:,\[{]\s*(?:t|tr|tru|f|fa|fal|fals|n|nu|nul|-|-?\d+\.(?:\d*[eE][+-]?)?|-?\d+[eE][+-]?)$/i.test(text)) {
		// Incomplete boolean, null, or number literal after a value delimiter.
		const stripped = text.replace(/([:,\[{])\s*(?:t|tr|tru|f|fa|fal|fals|n|nu|nul|-|-?\d+\.(?:\d*[eE][+-]?)?|-?\d+[eE][+-]?)$/i, '$1')
		text = stripped.endsWith(':') ? `${stripped}null` : stripped.replace(/,\s*$/, '')
	}

	for (let i = stack.length - 1; i >= 0; i--) {
		text += stack[i] === '{' ? '}' : ']'
	}

	try {
		return JSON.parse(text)
	} catch {
		return null
	}
}
