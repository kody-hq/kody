export type RuntimeCallError = {
	name: string
	message: string
	code?: string
}

const ErrorCtor = Error
const defineProperty = Object.defineProperty

export function runtimeCallErrorFromWire(wire: RuntimeCallError): Error {
	const error = new ErrorCtor(wire.message)
	defineProperty(error, 'name', {
		value: wire.name,
		writable: true,
		configurable: true,
		enumerable: true,
	})
	if (wire.code !== undefined) {
		defineProperty(error, 'code', {
			value: wire.code,
			writable: true,
			configurable: true,
			enumerable: true,
		})
	}
	return error
}

export const runtimeCallErrorFromWireSource = `
const __kodyRuntimeErrorFromWire = ((ErrorCtor, defineProperty) => (wire) => {
	const error = new ErrorCtor(typeof wire === 'string' ? wire : wire.message);
	if (typeof wire.name === 'string') {
		defineProperty(error, 'name', { value: wire.name, writable: true, configurable: true, enumerable: true });
	}
	if (typeof wire.code === 'string') {
		defineProperty(error, 'code', { value: wire.code, writable: true, configurable: true, enumerable: true });
	}
	return error;
})(Error, Object.defineProperty);`
