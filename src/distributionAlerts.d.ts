export function getStatoConfermaDistribuzione(): boolean;
export function salvaConfermaDistribuzione(): void;
export function estraiTerapieDaAppwrite(resData: any): any;
export function calcolaDistribuzionePianiCompleta(medications?: any[], resData?: any): any;
export function getIdsConfermatiNonInUso(): string[];
export function salvaConfermaNonInUso(ids?: string[]): void;
export function isTerapiaScaduta(raw: any): boolean;
export function calcolaFarmaciNonInUso(medications?: any[], resData?: any): any[];
export function calcolaOrdiniDaGiacenza(medications?: any[], resData?: any): any;