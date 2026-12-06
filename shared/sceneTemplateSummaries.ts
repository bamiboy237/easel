export interface SceneTemplateSummary {
	id: string
	title: string
	useFor: string
	params: { name: string; min: number; max: number }[]
}

export const BUILT_IN_TEMPLATE_SUMMARIES: readonly SceneTemplateSummary[] = [
	{
		id: 'projectile',
		title: 'Projectile motion',
		useFor: 'a launched ball under gravity: range, flight time, and peak height against launch speed and angle',
		params: [
			{ name: 'v0', min: 5, max: 30 },
			{ name: 'theta', min: 5, max: 85 },
			{ name: 'g', min: 1, max: 20 },
		],
	},
	{
		id: 'pendulum',
		title: 'Pendulum, any angle',
		useFor: 'a swinging pendulum at any release angle, including large angles where the small-angle period fails; stepped in time',
		params: [
			{ name: 'L', min: 0.5, max: 2.4 },
			{ name: 'th0', min: 5, max: 170 },
			{ name: 'g', min: 1, max: 20 },
		],
	},
	{
		id: 'spring',
		title: 'Mass on a spring, with damping',
		useFor: 'simple harmonic motion and damping: a mass on a spring with stiffness, mass, and a damping coefficient; stepped in time',
		params: [
			{ name: 'k', min: 0.5, max: 20 },
			{ name: 'm', min: 0.2, max: 5 },
			{ name: 'c', min: 0, max: 3 },
			{ name: 'x0', min: 0.2, max: 1.4 },
		],
	},
	{
		id: 'orbit',
		title: 'Orbit under gravity',
		useFor: 'a planet or satellite orbiting a star: circles and ellipses from the starting speed, Kepler motion; stepped in time',
		params: [
			{ name: 'v0', min: 0.6, max: 1.3 },
			{ name: 'GM', min: 0.5, max: 2 },
		],
	},
	{
		id: 'incline',
		title: 'Block on an incline',
		useFor: 'forces on a block on a ramp: weight components, normal force, friction, and acceleration against the angle',
		params: [
			{ name: 'theta', min: 5, max: 55 },
			{ name: 'm', min: 0.5, max: 5 },
			{ name: 'mu', min: 0, max: 0.8 },
		],
	},
	{
		id: 'push',
		title: 'Pushed box with friction',
		useFor: "Newton's second law with friction: a box pushed across a floor, net force and acceleration against push, mass, and μ",
		params: [
			{ name: 'F', min: 0, max: 40 },
			{ name: 'm', min: 0.5, max: 5 },
			{ name: 'mu', min: 0, max: 1 },
		],
	},
	{
		id: 'travelling-wave',
		title: 'Travelling wave',
		useFor: 'a wave moving along a string: amplitude, wavelength, frequency, and wave speed v = λf',
		params: [
			{ name: 'A', min: 0.2, max: 3 },
			{ name: 'lambda', min: 2, max: 12 },
			{ name: 'f', min: 0.1, max: 2 },
		],
	},
	{
		id: 'standing-wave',
		title: 'Standing wave on a string',
		useFor: 'harmonics on a string fixed at both ends: nodes, antinodes, and wavelength 2L/n',
		params: [
			{ name: 'n', min: 1, max: 6 },
			{ name: 'A', min: 0.2, max: 2 },
		],
	},
	{
		id: 'vector-sum',
		title: 'Adding vectors head to tail',
		useFor: 'vector addition and components: drag the tips of two vectors and see their sum',
		params: [
			{ name: 'ax', min: -1, max: 6 },
			{ name: 'ay', min: -1, max: 6 },
			{ name: 'bx', min: -2, max: 4 },
			{ name: 'by', min: -2, max: 4 },
		],
	},
	{
		id: 'bouncing-ball',
		title: 'Bouncing ball',
		useFor: 'a ball dropped onto a floor that loses energy at each bounce: the coefficient of restitution; stepped in time with events',
		params: [
			{ name: 'h0', min: 1, max: 5.5 },
			{ name: 'e', min: 0.1, max: 1 },
		],
	},
	{
		id: 'collision',
		title: 'Collision of two carts',
		useFor: 'momentum in one dimension: two carts collide, elastic to perfectly inelastic by the coefficient of restitution e',
		params: [
			{ name: 'm1', min: 0.5, max: 5 },
			{ name: 'm2', min: 0.5, max: 5 },
			{ name: 'v1', min: 0, max: 6 },
			{ name: 'v2', min: -3, max: 3 },
			{ name: 'e', min: 0, max: 1 },
		],
	},
	{
		id: 'circular-motion',
		title: 'Circular motion',
		useFor: 'an object moving in a circle at constant speed: velocity along the path, centripetal acceleration v²/r toward the centre, and the period',
		params: [
			{ name: 'r', min: 0.5, max: 3 },
			{ name: 'v', min: 0.5, max: 6 },
		],
	},
	{
		id: 'atwood',
		title: 'Atwood machine',
		useFor: 'two masses on a rope over a pulley: acceleration (m₂ − m₁)g/(m₁ + m₂) and rope tension',
		params: [
			{ name: 'm1', min: 0.5, max: 5 },
			{ name: 'm2', min: 0.5, max: 5 },
		],
	},
	{
		id: 'air-drag',
		title: 'Falling with air drag',
		useFor: 'a falling object with air resistance reaching terminal velocity √(mg/k), dropped beside one in free fall; stepped in time',
		params: [
			{ name: 'm', min: 0.2, max: 3 },
			{ name: 'k', min: 0.05, max: 1 },
		],
	},
	{
		id: 'beats',
		title: 'Superposition and beats',
		useFor: 'adding two waves of close frequencies: interference, the beat envelope, and beat frequency |f₁ − f₂|',
		params: [
			{ name: 'f1', min: 1, max: 10 },
			{ name: 'f2', min: 1, max: 10 },
		],
	},
	{
		id: 'lever',
		title: 'Lever and torque balance',
		useFor: 'torque and balance on a lever or seesaw: masses at distances from the pivot, balanced when m₁d₁ = m₂d₂',
		params: [
			{ name: 'm1', min: 0.5, max: 5 },
			{ name: 'd1', min: 0.5, max: 4 },
			{ name: 'm2', min: 0.5, max: 5 },
			{ name: 'd2', min: 0.5, max: 4 },
		],
	},
]
