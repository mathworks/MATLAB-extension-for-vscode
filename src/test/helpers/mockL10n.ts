type L10nArgValue = string | number | boolean
type L10nArgs = Record<string, L10nArgValue> | L10nArgValue[]

interface L10nOptions {
    message: string
    args?: L10nArgs
    comment?: string | string[]
}

export const mockL10n = {
    bundle: undefined as Record<string, string> | undefined,
    t: (
        messageOrOptions: string | L10nOptions,
        namedArgs?: Record<string, L10nArgValue>
    ): string => {
        const message = typeof messageOrOptions === 'string' ? messageOrOptions : messageOrOptions.message
        const args = typeof messageOrOptions === 'string' ? namedArgs : messageOrOptions.args

        if (Array.isArray(args)) {
            return args.reduce<string>((localized, arg, index) => localized.replace(`{${index}}`, String(arg)), message)
        }

        if (args != null) {
            return Object.entries(args).reduce((localized, [key, value]) => localized.replace(`{${key}}`, String(value)), message)
        }

        return message
    }
}
