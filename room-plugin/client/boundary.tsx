import {Component,type ComponentType,type ReactNode} from 'react';

type Props={children:ReactNode;fallback:(error:Error,retry:()=>void)=>ReactNode};
type State={error:Error|null};

/** F5-N3: one part that fails to render shows a short note in its own place; the rest of the card or sheet stays.
 * Written without `class` syntax: on the phone app (0.9.0-beta.2) a plugin bundle's class declaration came
 * out undefined, which broke every room card. React only needs the Component prototype and the static hook. */
function BoundaryImpl(this:Component<Props,State>,props:Props){(Component as unknown as (this:unknown,p:Props)=>void).call(this,props);this.state={error:null};}
BoundaryImpl.prototype=Object.create(Component.prototype);
BoundaryImpl.prototype.constructor=BoundaryImpl;
(BoundaryImpl as unknown as {getDerivedStateFromError:(error:unknown)=>State}).getDerivedStateFromError=(error:unknown)=>({error:error instanceof Error?error:Error(String(error))});
BoundaryImpl.prototype.componentDidCatch=function(error:unknown){console.warn('[room] a part failed to render',error);};
BoundaryImpl.prototype.render=function(this:Component<Props,State>){return this.state.error?this.props.fallback(this.state.error,()=>this.setState({error:null})):this.props.children;};
export const Boundary=BoundaryImpl as unknown as ComponentType<Props>;
