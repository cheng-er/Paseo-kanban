import {Text} from 'react-native';
import {useModels} from './api.ts';
import {Pill,usePalette} from './ui.tsx';
import {taskModelLabel} from '../shared/core/controller-presentation.ts';

export function TaskModel({config,tier,chip=false}:{config:{provider:string;model:string|null;name:string;alias?:string};tier?:string;chip?:boolean}){
 const p=usePalette(),models=useModels(config.provider);
 const label=taskModelLabel(config,models.data?.models.find(model=>model.id===config.model)?.name,tier);
 return chip?<Pill label={label} tone="plain"/>:<Text style={p.small}>{label}</Text>;
}
