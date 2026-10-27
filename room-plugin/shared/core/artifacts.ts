export interface ArtifactPreview {path:string;name:string;size:number;kind:'text'|'image'|'other';truncated:boolean;references:string[];text?:string;dataUri?:string}
export function relativeArtifactPath(workdir:string,file:string):string{
 const dir=workdir.replace(/\\/g,'/').replace(/\/+$/,''),value=file.replace(/\\/g,'/');
 return value.toLowerCase().startsWith(dir.toLowerCase()+'/')?value.slice(dir.length+1):value;
}
