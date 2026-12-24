import { language, type Language } from '../language.js'
import { en, type Messages } from './en.js'
import { ja } from './ja.js'
import { ko } from './ko.js'

export const catalogs: Record<Language, Messages> = { en, ko, ja }
export const messages = catalogs[language()]
