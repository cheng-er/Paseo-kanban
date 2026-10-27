import {Text,View} from 'react-native';
import type {ControllerQuestion} from '../shared/core/questions.ts';
import {Button,type usePalette} from './ui.tsx';

// 0.16.0: all three surfaces render the same options and recommendation, including after a remote answer.
export function questionContent(q:ControllerQuestion,p:ReturnType<typeof usePalette>,disabled:boolean,answer:(key:string)=>void,AnswerButton:typeof Button=Button,compact=false){
 return <View style={{gap:8}} testID={`question-${q.id}`}><Text selectable style={p.body}>{q.question}</Text>
  {q.answer?<Text style={p.strong}>已选 {q.answer}</Text>:null}
  <View style={{gap:6,...(compact?{flexDirection:'row' as const,flexWrap:'wrap' as const}:{})}}>{q.options.map(o=><AnswerButton size={compact?'sm':'md'} style={compact?{alignSelf:'flex-start',maxWidth:'100%'}:undefined} key={o.key} label={`${o.key}. ${o.text}${o.key===q.recommend?'（推荐）':''}${o.key===q.answer?'（已选）':''}`} kind={o.key===(q.answer??q.recommend)?'primary':'secondary'} disabled={disabled||q.answer!==null} onPress={()=>answer(o.key)} testID={`question-${q.id}-${o.key}`}/>)}</View>
 </View>;
}
